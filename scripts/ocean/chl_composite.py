"""One chlorophyll picture of the Gulf from twelve days of satellite passes.

Why this exists. A single satellite pass is mostly cloud: on 2026-11-30
the newest one covered 4.7% of the Gulf box, and the three newest passes
from one satellite, stacked over the 8-day composite, filled 27% of the
water off Orange Beach. Rob looked at that map and asked why it was not
complete. Measured the same day, twelve days of passes from BOTH NOAA-20
and NOAA-21, newest on top, fill 87%.

Twenty-four full-resolution images cannot be stacked on a phone - each
is 14 MB once decoded - so they are stacked here, once, into one image.

    newest pass wins every pixel it saw;
    an older pass shows only through the holes above it.

So the picture is as fresh as the sky allowed at each spot, and the
metadata says how old the oldest part can be.

Source: NOAA CoastWatch ERDDAP, VIIRS chlorophyll, US sector, 750 m.
That server answers 502 to roughly one request in three and then works,
so every fetch retries.

    python scripts/ocean/chl_composite.py OUT_DIR
"""
import io
import json
import sys
import time
import urllib.request
from pathlib import Path

from PIL import Image

ERDDAP = "https://coastwatch.noaa.gov/erddap/griddap"
DATASETS = ["noaacwN20VIIRSchlNSWUSDaily", "noaacwN21VIIRSchlaNSWUSDaily"]
DAYS = 12
# Must match REGION in supabase/functions/refresh-ocean-maps/index.ts and
# SNAPSHOT_BOUNDS in src/ocean-snapshots.js. An overlay drawn with other
# bounds looks perfectly reasonable and is a hundred miles wrong.
S, W, N, E = 22.0, -98.5, 31.5, -77.5
STRIDE = 1
NAME = "chl-composite"
# --wide: the whole area the app's maps cover since 2026-12-02 - the Gulf
# including Mexico, the Caribbean and the Atlantic coast to Maine. Must
# match WIDE_BOUNDS in src/ocean-snapshots.js. Every second point (1.5 km),
# because at full resolution it is 26 million pixels a pass; the Gulf
# keeps its full-resolution picture, drawn on top.
if "--wide" in sys.argv:
    S, W, N, E = 8.0, -98.5, 45.0, -59.0
    STRIDE = 2
    NAME = "chl-composite-wide"
# The legend prints a log 0.03-30 mg/m3 rainbow; every layer uses it.
COLORBAR = ".colorBar=Rainbow||Log|0.03|30|"
TRIES = 4


def get(url, timeout=120):
    last = None
    for attempt in range(TRIES):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "reelintel-chl-composite"}), timeout=timeout) as r:
                return r.read()
        except Exception as e:  # 502s, timeouts: all retried the same way
            last = e
            time.sleep(3 + 3 * attempt)
    raise RuntimeError(f"{url[:110]}… failed {TRIES} times: {last}")


def pass_times(dataset):
    raw = get(f"{ERDDAP}/{dataset}.json?time%5Blast-{DAYS - 1}:1:last%5D", timeout=60)
    return [row[0] for row in json.loads(raw)["table"]["rows"]]


def pass_image(dataset, when):
    q = f"chlor_a%5B({when})%5D%5B(0.0)%5D%5B({S}):{STRIDE}:({N})%5D%5B({W}):{STRIDE}:({E})%5D&{COLORBAR}"
    data = get(f"{ERDDAP}/{dataset}.transparentPng?{q}")
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise RuntimeError(f"{dataset} {when}: not a PNG")
    return Image.open(io.BytesIO(data)).convert("RGBA")


def coverage(im):
    h = im.getchannel("A").histogram()
    return round(100 * (sum(h) - h[0]) / sum(h), 1)


def main(out_dir):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    passes = []
    for ds in DATASETS:
        try:
            passes += [(t, ds) for t in pass_times(ds)]
        except Exception as e:
            print(f"! could not list {ds}: {e}")
    if not passes:
        sys.exit("no pass times from either satellite - nothing published")
    passes.sort()  # oldest first, so each later one is laid over it

    canvas = None
    used, skipped = [], []
    failures_in_a_row = 0
    for when, ds in passes:
        try:
            im = pass_image(ds, when)
            failures_in_a_row = 0
        except Exception as e:
            skipped.append(f"{when[:10]} {ds[6:9]}: {e}")
            print(f"  ! {skipped[-1]}", flush=True)
            failures_in_a_row += 1
            # Four in a row is the server being down, not a bad request.
            # On 2026-12-01 it went down mid-run and the job spent sixteen
            # minutes asking for the other twenty-one.
            if failures_in_a_row >= 4:
                sys.exit(f"NOAA is not answering ({failures_in_a_row} passes in a row failed) - nothing published")
            continue
        if canvas is None:
            canvas = Image.new("RGBA", im.size, (0, 0, 0, 0))
        if im.size != canvas.size:
            im = im.resize(canvas.size, Image.NEAREST)
        canvas.alpha_composite(im)
        used.append({"time": when, "satellite": "NOAA-20" if "N20" in ds else "NOAA-21", "covers_pct": coverage(im)})
        print(f"  + {when[:10]} {ds[6:9]}  {used[-1]['covers_pct']:5.1f}%  -> stack {coverage(canvas):5.1f}%", flush=True)

    # Refuse to publish a thin picture. Half the passes missing means the
    # server was having a bad hour, and yesterday's full composite beats
    # today's partial one.
    if canvas is None or len(used) < len(passes) // 2 or coverage(canvas) < 15:
        sys.exit(f"only {len(used)} of {len(passes)} passes, {coverage(canvas) if canvas else 0}% - nothing published")

    # A fully transparent or fully opaque pixel is all this picture has, so
    # a 255-colour palette plus one clear entry loses nothing a rainbow
    # ramp shows and cuts the file to a fraction.
    alpha = canvas.getchannel("A")
    pal = canvas.convert("RGB").quantize(255, method=Image.Quantize.MEDIANCUT)
    # The palette must have a 256th entry for index 255 to exist. Without
    # it PIL wrote 255 colours and a transparency table that left index 255
    # out, so every empty pixel - cloud, land - came out opaque black, and
    # the Gulf picture laid a black sheet over the 8-day one beneath it
    # (found 2026-12-02).
    pal.putpalette((pal.getpalette()[: 255 * 3] + [0, 0, 0] * 256)[: 256 * 3])
    pal.paste(255, mask=alpha.point(lambda a: 255 if a == 0 else 0))
    pal.save(out / f"{NAME}.png", optimize=True, transparency=255)

    meta = {
        "schema": "reelintel-chl-composite/v1",
        "bounds": {"south": S, "west": W, "north": N, "east": E},
        "size": list(canvas.size),
        "newest_pass": used[-1]["time"],
        "oldest_pass": used[0]["time"],
        "passes_used": len(used),
        "covers_pct": coverage(canvas),
        "passes": used,
        "skipped": skipped,
    }
    (out / f"{NAME}.json").write_text(json.dumps(meta, indent=1) + "\n")

    # The newsletter's copy (Gulf only): small, flat, no see-through. The
    # email used NOAA's 8-day MODIS picture, which in early December was
    # mostly cloud holes - a few specks on black (Rob, 2026-12-08). This is
    # the same 12-day stack the app shows, on the email's own background,
    # 900 px wide, as a JPEG so it is a fraction of the 2 MB map layer.
    if NAME == "chl-composite":
        bg = Image.new("RGBA", canvas.size, (11, 22, 38, 255))
        bg.alpha_composite(canvas)
        w = 900
        email = bg.convert("RGB").resize((w, round(canvas.size[1] * w / canvas.size[0])), Image.LANCZOS)
        email.save(out / "chl-composite-email.jpg", quality=82, optimize=True, progressive=True)
        print(f"wrote chl-composite-email.jpg {email.size} {(out / 'chl-composite-email.jpg').stat().st_size // 1024} KB")
    size_kb = (out / f"{NAME}.png").stat().st_size // 1024
    print(f"wrote {NAME}.png {canvas.size} {size_kb} KB · {len(used)} passes · covers {meta['covers_pct']}% · skipped {len(skipped)}")


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    main(args[0] if args else "ocean-out")
