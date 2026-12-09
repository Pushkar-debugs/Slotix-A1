"""Offline check for the Slotix AI local ANPR stack.

Loads the fast-alpr models, samples frames from a video file (or an RTSP URL)
and prints what the pipeline reads. It writes nothing to the database.

Usage:
  .venv\\Scripts\\python.exe anpr_worker\\selftest.py
  .venv\\Scripts\\python.exe anpr_worker\\selftest.py uploads\\camera-videos\\clip.mp4
  .venv\\Scripts\\python.exe anpr_worker\\selftest.py rtsp://user:pass@host/stream
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

import cv2

sys.path.insert(0, str(Path(__file__).resolve().parent))
from anpr_worker import (  # noqa: E402
    CONFIDENCE,
    DETECTOR_MODEL,
    OCR_MODEL,
    MAX_WIDTH,
    crop_plate,
    enhance,
    normalize_plate,
    ocr_confidence,
    validate_plate,
)
from fast_alpr import ALPR  # noqa: E402


def main() -> int:
    source = sys.argv[1] if len(sys.argv) > 1 else str(
        Path(__file__).resolve().parent.parent
        / "uploads"
        / "camera-videos"
        / "1796754221317-1796753167656-Traffic_Signal.mp4"
    )
    print(f"source: {source}")
    print(f"models: detector={DETECTOR_MODEL} ocr={OCR_MODEL} threshold={CONFIDENCE} max_width={MAX_WIDTH}")

    started = time.time()
    alpr = ALPR(detector_model=DETECTOR_MODEL, ocr_model=OCR_MODEL)
    print(f"models loaded in {time.time() - started:.1f}s")

    cap = cv2.VideoCapture(source, cv2.CAP_FFMPEG) if source.lower().startswith("rtsp") else cv2.VideoCapture(source)
    if not cap.isOpened():
        print("cannot open the source")
        return 1

    frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    fps = cap.get(cv2.CAP_PROP_FPS) or 25
    print(f"frames={frames} fps={fps:.1f}")

    offsets = [5, 20, 40, 60, 80, 100, 110, 115]
    hits = 0
    for seconds in offsets:
        if frames > 0:
            cap.set(cv2.CAP_PROP_POS_FRAMES, min(frames - 1, int(seconds * fps)))
        ok, frame = cap.read()
        if not ok:
            print(f"t={seconds}s: read failed")
            continue
        prepared = enhance(frame)
        run_start = time.time()
        detections = alpr.detector.predict(prepared)
        results = []
        for detection in detections:
            plate_crop = crop_plate(prepared, getattr(detection, "bounding_box", None))
            if plate_crop is None:
                continue
            ocr = alpr.ocr.predict(plate_crop)
            if ocr is not None:
                results.append(ocr)
        elapsed = (time.time() - run_start) * 1000
        if not results:
            print(f"t={seconds}s: no plate ({elapsed:.0f} ms)")
            continue
        for ocr in results:
            raw = getattr(ocr, "text", "")
            confidence = ocr_confidence(ocr)
            plate = validate_plate(raw)
            verdict = f"ACCEPT {plate}" if plate and confidence >= CONFIDENCE else (
                "REVIEW " + (plate or normalize_plate(raw)) if plate else "REJECT invalid"
            )
            hits += 1 if plate and confidence >= CONFIDENCE else 0
            print(f"t={seconds}s: '{raw}' {confidence:.2f} -> {verdict} ({elapsed:.0f} ms)")
        print(f"t={seconds}s: inference {elapsed:.0f}ms")

    cap.release()
    print(f"accepted reads in this run: {hits}/{len(offsets)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
