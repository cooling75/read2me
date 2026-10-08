import io
from pathlib import Path

import pytest
from PIL import Image, ImageCms

from app import images

RED = (220, 20, 20)
WHITE = (255, 255, 255)
ORIENTATION = 0x0112
MAKE = 0x010F


def _encode(image: Image.Image, fmt: str = "JPEG", **params: object) -> io.BytesIO:
    buffer = io.BytesIO()
    image.save(buffer, format=fmt, **params)
    buffer.seek(0)
    return buffer


def _decode(data: bytes) -> Image.Image:
    image = Image.open(io.BytesIO(data))
    image.load()
    return image


def test_three_widths_keep_aspect_ratio() -> None:
    page = images.render_page(_encode(Image.new("RGB", (2400, 1600), RED)))

    assert (page.width, page.height) == (2400, 1600)
    sizes = {target: _decode(data).size for target, data in page.files.items()}
    assert sizes == {480: (480, 320), 1080: (1080, 720), 1920: (1920, 1280)}
    assert all(_decode(data).format == "WEBP" for data in page.files.values())
    assert page.size == sum(len(data) for data in page.files.values())


def test_narrow_image_is_not_upscaled_but_every_file_exists() -> None:
    page = images.render_page(_encode(Image.new("RGB", (800, 600), RED)))

    sizes = {target: _decode(data).size for target, data in page.files.items()}
    assert sizes == {480: (480, 360), 1080: (800, 600), 1920: (800, 600)}


def test_portrait_photo_with_exif_rotation_is_upright() -> None:
    # So legt eine Telefonkamera ein Hochkantfoto ab: Pixel quer, Orientierung 6
    # (zum Anzeigen 90 Grad im Uhrzeigersinn drehen).
    raw = Image.new("RGB", (300, 200), WHITE)
    raw.paste(RED, (0, 0, 60, 60))  # Markierung oben links in den Rohpixeln
    exif = Image.Exif()
    exif[ORIENTATION] = 6

    page = images.render_page(_encode(raw, exif=exif.tobytes(), quality=95))

    assert (page.width, page.height) == (200, 300)
    upright = _decode(page.files[1920]).convert("RGB")
    assert upright.size == (200, 300)
    # Nach der Drehung liegt die Markierung oben rechts.
    assert _is_red(upright.getpixel((170, 30)))
    assert not _is_red(upright.getpixel((30, 30)))
    assert not _is_red(upright.getpixel((170, 270)))


def test_metadata_is_discarded() -> None:
    exif = Image.Exif()
    exif[ORIENTATION] = 6
    exif[MAKE] = "Telefon"
    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    source = _encode(Image.new("RGB", (600, 400), RED), exif=exif.tobytes(), icc_profile=icc)

    page = images.render_page(source)

    for data in page.files.values():
        stored = _decode(data)
        assert not {"exif", "icc_profile", "xmp"} & set(stored.info)
        assert len(stored.getexif()) == 0


@pytest.mark.parametrize(
    ("mode", "fmt", "expected"),
    [("RGBA", "PNG", "RGBA"), ("P", "PNG", "RGB"), ("L", "PNG", "RGB"), ("CMYK", "JPEG", "RGB")],
)
def test_common_image_modes_are_accepted(mode: str, fmt: str, expected: str) -> None:
    page = images.render_page(_encode(Image.new(mode, (64, 48)), fmt))

    assert (page.width, page.height) == (64, 48)
    assert _decode(page.files[480]).mode == expected


@pytest.mark.parametrize("data", [b"", b"kein Bild", b"\xff\xd8\xff\xe0 abgeschnitten"])
def test_unreadable_data_is_rejected(data: bytes) -> None:
    with pytest.raises(images.InvalidImage):
        images.render_page(io.BytesIO(data))


def test_rename_pages_swaps_files_without_touching_content(tmp_path: Path) -> None:
    contents = {
        (index, width): f"{index}-{width}".encode() for index in range(3) for width in images.WIDTHS
    }
    for (index, width), data in contents.items():
        images.page_path(tmp_path, index, width).write_bytes(data)

    images.rename_pages(tmp_path, [(1, 0), (0, 1), (2, 2)])

    for width in images.WIDTHS:
        assert images.page_path(tmp_path, 0, width).read_bytes() == contents[(1, width)]
        assert images.page_path(tmp_path, 1, width).read_bytes() == contents[(0, width)]
        assert images.page_path(tmp_path, 2, width).read_bytes() == contents[(2, width)]
    assert len(list(tmp_path.iterdir())) == 9


def test_directory_size_counts_stored_files(tmp_path: Path) -> None:
    directory = images.book_dir(tmp_path, "buch")
    assert images.directory_size(directory) == 0
    directory.mkdir(parents=True)
    (directory / "0_480.webp").write_bytes(b"x" * 10)
    (directory / "0_1080.webp").write_bytes(b"x" * 32)
    assert images.directory_size(directory) == 42


def _is_red(pixel: object) -> bool:
    assert isinstance(pixel, tuple)
    r, g, b = pixel[:3]
    return bool(r > 180 and g < 80 and b < 80)
