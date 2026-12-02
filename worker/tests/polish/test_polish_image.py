"""pytest:worker/polish (image part): the pipeline's golden outputs, with no model and no stack.

A stub mask (the true subject with a soft edge) stands in for rembg: canvas size, padding within
1%, shadow present, subject pixels unchanged (delta E under 1), the mask guard and the cleanup
rules.
"""

import io
import json
import math
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageCms
from saver_worker.handlers import polish
from saver_worker.handlers.polish import (
    BACKDROP,
    PolishParams,
    PolishSettings,
    clean_mask,
    compose,
    decode,
    is_flat,
    render,
    use_lean,
)
from saver_worker.jobs import ConfigError, JobError
from scipy import ndimage
from tests.polish.synth import delta_e, png_bytes, product_image, soft_alpha

GOLDEN = Path(__file__).parent / "golden"
BACKDROP_ARRAY = np.array(BACKDROP, np.uint8)


@pytest.fixture(scope="module")
def photo():
    image, truth = product_image()
    return image, truth, np.asarray(image)


def subject_box(subject: np.ndarray) -> tuple[int, int, int, int]:
    rows, cols = np.flatnonzero(subject.any(axis=1)), np.flatnonzero(subject.any(axis=0))
    return cols[0], rows[0], cols[-1] + 1, rows[-1] + 1


def decoded(png: bytes) -> np.ndarray:
    with Image.open(io.BytesIO(png)) as image:
        return np.asarray(image.convert("RGB"))


def test_canvas_is_square_and_sized_from_the_subject(photo):
    image, truth, rgb = photo
    subject = clean_mask(soft_alpha(truth))
    left, top, right, bottom = subject_box(subject)
    for padding in (0, 5, 12, 30):
        result = compose(rgb, subject, PolishParams(padding, "soft"))
        long_edge = max(right - left, bottom - top)
        assert result.image.size == (result.side, result.side)
        assert result.side == math.ceil(long_edge / (1 - 2 * padding / 100))
        assert result.scale == 1.0


@pytest.mark.parametrize("padding", [5.0, 12.0, 25.0])
def test_padding_is_within_one_percent_of_the_canvas(photo, padding):
    image, truth, rgb = photo
    out = render(image, soft_alpha(truth), PolishParams(padding, "none"), None)
    pixels = decoded(out.png)
    ink = np.any(pixels != BACKDROP_ARRAY, axis=2)
    rows, cols = np.flatnonzero(ink.any(axis=1)), np.flatnonzero(ink.any(axis=0))
    side = out.side
    margins = {
        "left": cols[0] / side,
        "right": (side - 1 - cols[-1]) / side,
        "top": rows[0] / side,
        "bottom": (side - 1 - rows[-1]) / side,
    }
    # The subject is wider than tall, so the left and right margins carry the padding.
    assert abs(margins["left"] - padding / 100) <= 0.01
    assert abs(margins["right"] - padding / 100) <= 0.01
    # The short axis is centered.
    assert abs(margins["top"] - margins["bottom"]) <= 0.01


def test_default_padding_is_twelve_percent(photo):
    image, truth, _ = photo
    assert PolishParams.from_job({}).padding_pct == 12.0
    out = render(image, soft_alpha(truth), PolishParams.from_job({}), None)
    left, _, right, _ = subject_box(clean_mask(soft_alpha(truth)))
    assert abs((out.side - (right - left)) / 2 / out.side - 0.12) <= 0.01


def test_shadow_is_present_under_the_subject_and_absent_when_off(photo):
    image, truth, rgb = photo
    subject = clean_mask(soft_alpha(truth))
    box = compose(rgb, subject, PolishParams(12, "none")).box
    x0, y0, x1, y1 = box
    renders = {
        k: decoded(render(image, soft_alpha(truth), PolishParams(12, k), None).png)
        for k in polish.SHADOWS
    }

    def under(pixels):
        return pixels[y1 : y1 + 30, x0 + (x1 - x0) // 4 : x1 - (x1 - x0) // 4].astype(int).mean()

    assert under(renders["none"]) == BACKDROP[0]
    assert under(renders["soft"]) < BACKDROP[0] - 8
    assert under(renders["strong"]) < under(renders["soft"]) - 8
    # The shadow stays near the subject: the top margin and the corners are the plain backdrop.
    for kind in ("soft", "strong"):
        pixels = renders[kind]
        assert (pixels[:y0] == BACKDROP_ARRAY).all()
        assert (pixels[:, :4] == BACKDROP_ARRAY).all()
    # Without a shadow, every pixel outside the subject's box is the backdrop.
    outside = np.ones(renders["none"].shape[:2], bool)
    outside[y0:y1, x0:x1] = False
    assert (renders["none"][outside] == BACKDROP_ARRAY).all()


def test_subject_pixels_are_unchanged(photo):
    image, truth, rgb = photo
    subject = clean_mask(soft_alpha(truth))
    left, top, right, bottom = subject_box(subject)
    out = render(image, soft_alpha(truth), PolishParams(12, "soft"), None)
    pixels = decoded(out.png)
    x0, y0, x1, y1 = compose(rgb, subject, PolishParams(12, "soft")).box
    assert (x1 - x0, y1 - y0) == (right - left, bottom - top)

    interior = ndimage.binary_erosion(subject, iterations=4)
    ys, xs = np.nonzero(interior)
    pick = np.random.default_rng(1).choice(len(ys), 4000, replace=False)
    ys, xs = ys[pick], xs[pick]
    source = rgb[ys, xs]
    result = pixels[ys - top + y0, xs - left + x0]
    assert delta_e(source, result).max() < 1
    # In fact the pixels are identical; only the edge band is blended.
    assert (source == result).all()
    inner = ndimage.binary_erosion(subject, iterations=4)
    window = np.zeros_like(subject)
    window[top:bottom, left:right] = True
    changed = np.any(pixels[y0:y1, x0:x1] != rgb[top:bottom, left:right], axis=2)
    assert not (changed & inner[top:bottom, left:right]).any()


def test_edge_feather_is_at_most_a_few_pixels(photo):
    image, truth, rgb = photo
    subject = clean_mask(soft_alpha(truth))
    left, top, right, bottom = subject_box(subject)
    out = render(image, soft_alpha(truth), PolishParams(12, "none"), None)
    x0, y0, _, _ = compose(rgb, subject, PolishParams(12, "none")).box
    pixels = decoded(out.png)
    row = bottom - 80  # below the blue band, above the rounded corners
    line = pixels[row - top + y0, x0 : x0 + 8, 0].astype(
        int
    )  # the red body starts at the left edge
    blended = [i for i, v in enumerate(line) if v not in (200, int(BACKDROP[0]))]
    assert 1 <= len(blended) <= 3
    assert line[-1] == 200


def test_large_subject_is_scaled_to_the_canvas_cap(photo, monkeypatch):
    image, truth, rgb = photo
    monkeypatch.setattr(polish, "MAX_SIDE", 400)
    out = render(image, soft_alpha(truth), PolishParams(12, "none"), None)
    pixels = decoded(out.png)
    assert out.side == 400 and pixels.shape[:2] == (400, 400)
    ink = np.any(pixels != BACKDROP_ARRAY, axis=2)
    cols = np.flatnonzero(ink.any(axis=0))
    assert abs(cols[0] / 400 - 0.12) <= 0.01
    # A flat patch of the red body keeps its color after resampling.
    centre = pixels[120, 150:170]
    assert delta_e(centre, np.tile(np.array([200, 40, 40], np.uint8), (len(centre), 1))).max() < 1


def test_cleanup_repairs_model_defects(photo):
    """A hole in the subject and a speck of background in the mask do not reach the result."""
    image, truth, _ = photo
    params = PolishParams(12, "soft")
    clean = render(image, soft_alpha(truth), params, None)
    defective = render(image, soft_alpha(truth, defects=True), params, None)
    assert defective.png == clean.png


def test_output_is_deterministic(photo):
    image, truth, _ = photo
    params = PolishParams(12, "soft")
    first = render(image, soft_alpha(truth), params, None)
    second = render(image, soft_alpha(truth), params, None)
    assert first.png == second.png


@pytest.mark.parametrize(
    ("name", "params"),
    [
        ("soft_12", PolishParams(12, "soft")),
        ("none_20", PolishParams(20, "none")),
        ("strong_0", PolishParams(0, "strong")),
    ],
)
def test_golden_outputs(name, params):
    """Output of the fixed source and mask against the committed goldens. Tolerance covers
    rounding differences between library versions."""
    source = Image.open(GOLDEN / "source.png").convert("RGB")
    alpha = np.asarray(Image.open(GOLDEN / "mask.png"))
    out = decoded(render(source, alpha, params, None).png)
    expected = np.asarray(Image.open(GOLDEN / f"expected_{name}.png").convert("RGB"))
    assert out.shape == expected.shape
    diff = np.abs(out.astype(int) - expected.astype(int))
    assert diff.max() <= 3
    assert diff.mean() < 0.05


def test_cover_original_is_not_modified(photo):
    image, truth, _ = photo
    before = image.tobytes()
    alpha = soft_alpha(truth)
    alpha_before = alpha.copy()
    render(image, alpha, PolishParams(), None)
    assert image.tobytes() == before
    assert (alpha == alpha_before).all()


def test_mask_guard_triggers_on_a_blank_image():
    for color in ((255, 255, 255), (128, 128, 128), (0, 0, 0)):
        assert is_flat(Image.new("RGB", (1600, 1600), color))
    noisy = np.random.default_rng(0).normal(128, 1.0, (400, 400, 3)).clip(0, 255).astype(np.uint8)
    assert is_flat(Image.fromarray(noisy))
    assert not is_flat(product_image()[0])


def test_mask_guard_rejects_empty_and_full_masks(photo):
    image, truth, _ = photo
    for alpha in (np.zeros(truth.shape, np.uint8), np.full(truth.shape, 255, np.uint8)):
        with pytest.raises(JobError) as caught:
            render(image, alpha, PolishParams(), None)
        assert caught.value.message == "Couldn't isolate the item"
        assert (caught.value.retryable, caught.value.code) == (False, "mask_guard")
    tiny = np.zeros(truth.shape, np.uint8)
    tiny[100:140, 100:140] = 255  # 0.3% of the image
    with pytest.raises(JobError):
        render(image, tiny, PolishParams(), None)
    just_enough = np.zeros(truth.shape, np.uint8)
    just_enough[100:260, 100:240] = 255  # 4.7% of the image: under the limit
    with pytest.raises(JobError):
        render(image, just_enough, PolishParams(), None)
    enough = np.zeros(truth.shape, np.uint8)
    enough[100:260, 100:260] = 255  # 5.3%
    assert render(image, enough, PolishParams(), None).area == pytest.approx(0.0533, abs=0.001)


def test_clean_mask_fills_small_holes_and_keeps_large_ones():
    mask = np.zeros((300, 300), np.uint8)
    mask[20:280, 20:280] = 255
    mask[100:104, 100:104] = 0  # small
    mask[150:230, 150:230] = 0  # large: a real opening in the item
    cleaned = clean_mask(mask)
    assert cleaned[100:104, 100:104].all()
    assert not cleaned[150:230, 150:230].any()


def test_clean_mask_drops_specks_but_keeps_both_shoes():
    mask = np.zeros((400, 600), np.uint8)
    mask[100:300, 40:240] = 255  # left shoe
    mask[100:300, 340:540] = 255  # right shoe
    mask[20:26, 20:26] = 255  # speck
    mask[350:356, 500:540] = 255  # sliver
    cleaned = clean_mask(mask)
    assert cleaned[100:300, 40:240].all() and cleaned[100:300, 340:540].all()
    assert not cleaned[20:26, 20:26].any() and not cleaned[350:356, 500:540].any()
    assert cleaned.sum() == 2 * 200 * 200


def test_params_take_defaults_and_clamp():
    assert PolishParams.from_job({"padding_pct": 20, "shadow": "strong"}) == PolishParams(
        20.0, "strong"
    )
    assert PolishParams.from_job({"padding_pct": -5}).padding_pct == 0.0
    assert PolishParams.from_job({"padding_pct": 90}).padding_pct == 30.0
    for bad in ("12", None, True, float("nan"), [12]):
        assert PolishParams.from_job({"padding_pct": bad}).padding_pct == 12.0
    assert PolishParams.from_job({"shadow": False}).shadow == "none"
    assert PolishParams.from_job({"shadow": True}).shadow == "soft"
    assert PolishParams.from_job({"shadow": "huge"}).shadow == "soft"
    assert PolishParams.from_job({"use_original": True}) == PolishParams()


def test_settings_from_env():
    assert PolishSettings.from_env({}) == PolishSettings("birefnet-general-lite", 4, "auto")
    low = PolishSettings.from_env(
        {"POLISH_MODEL": "isnet-general-use", "POLISH_THREADS": "0", "POLISH_LEAN": "ON"}
    )
    assert low == PolishSettings("isnet-general-use", 0, "on")
    for env in (
        {"POLISH_MODEL": "bria-rmbg"},
        {"POLISH_MODEL": "birefnet-general"},
        {"POLISH_THREADS": "many"},
        {"POLISH_THREADS": "-1"},
        {"POLISH_LEAN": "maybe"},
    ):
        with pytest.raises(ConfigError):
            PolishSettings.from_env(env)


def test_lean_follows_the_container_memory():
    gib = 2**30
    default = PolishSettings()
    assert use_lean(default, None) is False
    assert use_lean(default, 16 * gib) is False
    assert use_lean(default, 13 * gib) is True
    assert use_lean(PolishSettings(lean="off"), 8 * gib) is False
    assert use_lean(PolishSettings(lean="on"), None) is True
    small = PolishSettings(model="isnet-general-use")
    assert use_lean(small, 4 * gib) is False
    assert use_lean(small, 3 * gib) is True


def test_decode_applies_exif_orientation_and_flattens_transparency():
    rgb = Image.new("RGB", (60, 40), (10, 200, 10))
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90 degrees
    buf = io.BytesIO()
    rgb.save(buf, "JPEG", exif=exif, quality=95)
    image, _ = decode(buf.getvalue())
    assert image.size == (40, 60)

    rgba = Image.new("RGBA", (10, 10), (0, 0, 0, 0))
    rgba.putpixel((5, 5), (255, 0, 0, 255))
    image, _ = decode(png_bytes(rgba))
    assert image.getpixel((0, 0)) == (255, 255, 255) and image.getpixel((5, 5)) == (255, 0, 0)


def test_decode_refuses_bad_and_oversized_input(monkeypatch):
    with pytest.raises(JobError) as caught:
        decode(b"not an image")
    assert (caught.value.retryable, caught.value.code) == (False, "decode_failed")
    monkeypatch.setattr(polish, "MAX_SOURCE_PIXELS", 100)
    with pytest.raises(JobError) as caught:
        decode(png_bytes(Image.new("RGB", (20, 20))))
    assert (caught.value.retryable, caught.value.code) == (False, "too_large")


def test_icc_profile_goes_through_to_the_output(photo):
    image, truth, _ = photo
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    buf = io.BytesIO()
    image.save(buf, "PNG", icc_profile=profile)
    source, icc = decode(buf.getvalue())
    assert icc == profile
    out = render(source, soft_alpha(truth), PolishParams(), icc)
    with Image.open(io.BytesIO(out.png)) as result:
        assert result.info["icc_profile"] == profile


def test_cli_times_the_pipeline_and_writes_the_result(photo, tmp_path, monkeypatch, capsys):
    """The home-box check (`python -m saver_worker.handlers.polish`) keeps working."""
    image, truth, _ = photo
    mask = soft_alpha(truth)

    class Stub:
        lean = False

        def __init__(self, settings, limit=None):
            pass

        def __call__(self, img):
            return mask

    monkeypatch.setattr(polish, "RembgSegmenter", Stub)
    good, blank = tmp_path / "good.png", tmp_path / "blank.png"
    good.write_bytes(png_bytes(image))
    blank.write_bytes(png_bytes(Image.new("RGB", (300, 300), (255, 255, 255))))

    assert polish.cli([str(good), str(blank), "--out", str(tmp_path / "out")], env={}) == 0

    lines = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert [line["status"] for line in lines] == ["ok", "failed"]
    assert lines[1]["code"] == "blank_image"
    assert lines[0]["model"] == "birefnet-general-lite" and lines[0]["process_peak_rss_mb"] > 0
    assert (tmp_path / "out" / "good.png").read_bytes()[:4] == b"\x89PNG"
