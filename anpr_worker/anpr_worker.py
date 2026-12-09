"""Slotix AI local ANPR worker.

Reads enabled cameras from the Slotix backend, pulls frames with OpenCV
(FFmpeg backend), detects and reads plates with fast-alpr on the CPU, and posts
accepted scans back to the backend. No paid API key is used.

Environment (read from the process environment, or from .env in the project
root when python-dotenv is not installed the values must be exported):

  SLOTIX_API_URL        Backend base URL. Default http://127.0.0.1:3000
  ANPR_WORKER_TOKEN     Shared secret. Must match the server's value.
  ANPR_CONFIDENCE       Minimum OCR confidence. Default 0.65
  ANPR_SAMPLE_SECONDS   Seconds between inference runs per camera. Default 0.4
  ANPR_COOLDOWN_SECONDS Seconds before the same plate on the same camera is
                        reported again. Default 5
  ANPR_READ_TIMEOUT_SECONDS  Seconds without a frame before the stream is
                        reopened. Default 3
  ANPR_MAX_WIDTH        Frame width used for inference. Default 1280
  ANPR_PREVIEW_SECONDS  Seconds between latest-frame uploads. Default 5
  ANPR_DETECTOR_MODEL   Default yolo-v9-t-384-license-plate-end2end
  ANPR_OCR_MODEL        Default cct-s-v2-global-model. Measured better than
                        global-plates-mobile-vit-v2-model on the test traffic
                        video (full 10-character Indian reads).
"""

from __future__ import annotations

import base64
import os
import re
import signal
import socket
import sys
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional
from urllib.parse import quote, urlsplit, urlunsplit

# FFmpeg must use TCP and give up quickly, or OpenCV can hang forever on a
# dead RTSP stream. This has to be set before cv2 is imported.
os.environ.setdefault(
    "OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp|stimeout;5000000"
)

import cv2
import numpy as np
import requests

try:
    from dotenv import load_dotenv

    load_dotenv(
        os.path.join(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"
        )
    )
except Exception:  # dotenv is optional; exported variables also work
    pass

try:
    import onnxruntime as _ort

    # Hide the harmless shape-merge warnings on CPU.
    _ort.set_default_logger_severity(3)

    _CPU_INTER_OP = int(os.environ.get("ANPR_ONNX_INTER_OP", "0"))
    _CPU_INTRA_OP = int(os.environ.get("ANPR_ONNX_INTRA_OP", "0"))
    if _CPU_INTRA_OP == 0:
        import multiprocessing as _mp

        _CPU_INTRA_OP = _mp.cpu_count() or 1
    if _CPU_INTER_OP == 0:
        _CPU_INTER_OP = max(1, _CPU_INTRA_OP // 2)
    _ort.set_default_session_options(
        _ort.SessionOptions()  # type: ignore[attr-defined]
    )  # keep the import shape; real tuning is below
    _ORT_THREADS_SET = True
except Exception:  # pragma: no cover - optional tuning
    _ORT_THREADS_SET = False

try:
    from fast_alpr import ALPR
except Exception as exc:  # pragma: no cover - import guard
    print(f"[anpr] Cannot import fast-alpr: {exc}")
    print("[anpr] Run: .venv\\Scripts\\pip install -r anpr_worker\\requirements.txt")
    raise SystemExit(1)

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

def env_str(name: str, default: str) -> str:
    value = os.environ.get(name, "").strip()
    return value or default


def env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "").strip() or default)
    except ValueError:
        return default


def env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "").strip() or default)
    except ValueError:
        return default


API_URL = env_str("SLOTIX_API_URL", "http://127.0.0.1:3000").rstrip("/")
WORKER_TOKEN = os.environ.get("ANPR_WORKER_TOKEN", "").strip()
CONFIDENCE = env_float("ANPR_CONFIDENCE", 0.65)
# Fast scanning: about two to three passes per second, so a moving plate is
# caught in its first clear frame. Raise ANPR_SAMPLE_SECONDS on a slow CPU.
SAMPLE_SECONDS = max(0.3, env_float("ANPR_SAMPLE_SECONDS", 0.4))
COOLDOWN_SECONDS = max(1.0, env_float("ANPR_COOLDOWN_SECONDS", 5.0))
READ_TIMEOUT_SECONDS = max(1.0, env_float("ANPR_READ_TIMEOUT_SECONDS", 3.0))
MAX_WIDTH = max(320, env_int("ANPR_MAX_WIDTH", 1280))
PREVIEW_SECONDS = max(1.0, env_float("ANPR_PREVIEW_SECONDS", 5.0))
DETECTOR_MODEL = env_str("ANPR_DETECTOR_MODEL", "yolo-v9-t-384-license-plate-end2end")
OCR_MODEL = env_str("ANPR_OCR_MODEL", "cct-s-v2-global-model")
CAMERA_REFRESH_SECONDS = max(5.0, env_float("ANPR_CAMERA_REFRESH_SECONDS", 15.0))
# Retry a paused or starting stream often, so it starts scanning as soon as the
# phone app accepts the connection.
RECONNECT_SECONDS = max(1.0, env_float("ANPR_RECONNECT_SECONDS", 3.0))

STATE_CODES = {
    "AN", "AP", "AR", "AS", "BR", "CG", "CH", "DD", "DL", "DN", "GA", "GJ",
    "HP", "HR", "JH", "JK", "KA", "KL", "LA", "LD", "MH", "ML", "MN", "MP",
    "MZ", "NL", "OD", "OR", "PB", "PY", "RJ", "SK", "TG", "TN", "TR", "TS",
    "UK", "UP", "WB",
}

STANDARD_PLATE = re.compile(r"^[A-Z]{2}[0-9]{1,2}[A-Z]{1,3}[0-9]{4}$")
BH_PLATE = re.compile(r"^[0-9]{2}BH[0-9]{4}[A-Z]{1,2}$")

HEADERS = {"X-ANPR-Worker-Token": WORKER_TOKEN}
HTTP = requests.Session()
HTTP.headers.update(HEADERS)

# fast-alpr models are not documented as thread-safe, so inference is serialized.
INFER_LOCK = threading.Lock()

# Global ONNX session options, set once before the models are loaded. This
# keeps the worker from burning CPU across all sessions on a slow box.
def _apply_onnx_threads() -> None:
    if not _ORT_THREADS_SET:
        return
    try:
        options = onnxruntime.SessionOptions()  # type: ignore[attr-defined]
        options.inter_op_num_threads = _CPU_INTER_OP
        options.intra_op_num_threads = _CPU_INTRA_OP
        options.execution_mode = onnxruntime.ExecutionMode.ORT_SEQUENTIAL  # type: ignore[attr-defined]
        # Restore the default logger severity we already set above.
        options.log_severity_level = 3  # type: ignore[attr-defined]
    except Exception:
        return


def log(message: str) -> None:
    print(f"[anpr {time.strftime('%H:%M:%S')}] {message}", flush=True)


# ---------------------------------------------------------------------------
# Plate helpers
# ---------------------------------------------------------------------------

def probe_rtsp_port(url: str, timeout: float = 2.0) -> Optional[str]:
    """Quick TCP check before OpenCV opens the stream.

    RTSP always negotiates over TCP, so a closed port can never work. OpenCV can
    wait 30 s or more on such a port; this check answers in about 2 s and lets the
    retry loop run every few seconds while the phone app is paused.
    """
    try:
        parts = urlsplit(url)
        host = parts.hostname
        port = parts.port or 554
    except ValueError:
        return None
    if not host:
        return None
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return None
    except OSError as exc:
        reason = getattr(exc, "strerror", None) or str(exc)
        return f"{host}:{port} refused or timed out ({reason})"


def merge_credentials(url: str, username: str, password: str) -> str:
    """Add the camera sign-in to a stream URL, percent-encoding it.

    A password with `@`, `:`, `#`, `/` or a space breaks a hand-built URL, so
    every unsafe character is encoded here. An inline sign-in already in the URL
    always wins.
    """
    username = (username or "").strip()
    if not username:
        return url
    try:
        parts = urlsplit(url)
    except ValueError:
        return url
    if parts.username:
        return url
    host = parts.hostname or ""
    if not host:
        return url
    auth = f"{quote(username, safe='')}:{quote(password or '', safe='')}"
    netloc = f"{auth}@{host}"
    if parts.port:
        netloc += f":{parts.port}"
    return urlunsplit((parts.scheme, netloc, parts.path, parts.query, parts.fragment))


def normalize_plate(raw: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", (raw or "").upper())[:12]


def validate_plate(raw: str) -> Optional[str]:
    """Return the normalized plate only when it is a real Indian format."""
    plate = normalize_plate(raw)
    if BH_PLATE.match(plate):
        return plate
    if STANDARD_PLATE.match(plate) and plate[:2] in STATE_CODES:
        return plate
    return None


def ocr_confidence(ocr: Any) -> float:
    """fast-alpr reports one confidence per character, so use their mean."""
    value = getattr(ocr, "confidence", 0.0)
    if isinstance(value, (list, tuple)):
        numbers = [float(item) for item in value if isinstance(item, (int, float))]
        return sum(numbers) / len(numbers) if numbers else 0.0
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def enhance(frame: np.ndarray) -> np.ndarray:
    """Resize while keeping the aspect ratio, then lift local contrast."""
    height, width = frame.shape[:2]
    if width > MAX_WIDTH:
        scale = MAX_WIDTH / float(width)
        frame = cv2.resize(
            frame, (MAX_WIDTH, int(round(height * scale))), interpolation=cv2.INTER_AREA
        )
    lab = cv2.cvtColor(frame, cv2.COLOR_BGR2LAB)
    l_channel, a_channel, b_channel = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    merged = cv2.merge((clahe.apply(l_channel), a_channel, b_channel))
    return cv2.cvtColor(merged, cv2.COLOR_LAB2BGR)


def encode_jpeg(image: np.ndarray, quality: int = 80) -> Optional[str]:
    ok, buffer = cv2.imencode(".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        return None
    return base64.b64encode(buffer.tobytes()).decode("ascii")


def crop_plate(frame: np.ndarray, box: Any) -> Optional[np.ndarray]:
    try:
        x1, y1, x2, y2 = int(box.x1), int(box.y1), int(box.x2), int(box.y2)
    except Exception:
        return None
    height, width = frame.shape[:2]
    pad_x = max(4, int((x2 - x1) * 0.12))
    pad_y = max(4, int((y2 - y1) * 0.18))
    x1 = max(0, x1 - pad_x)
    y1 = max(0, y1 - pad_y)
    x2 = min(width, x2 + pad_x)
    y2 = min(height, y2 + pad_y)
    if x2 - x1 < 8 or y2 - y1 < 4:
        return None
    return frame[y1:y2, x1:x2].copy()


# ---------------------------------------------------------------------------
# Camera worker
# ---------------------------------------------------------------------------

@dataclass
class CameraConfig:
    id: int
    name: str
    source_type: str
    rtsp_url: str
    video_path: str
    username: str
    password: str
    zone: str
    enabled: bool


@dataclass
class WorkerState:
    state: str = "starting"
    last_frame_at: float = 0.0
    last_detection_at: float = 0.0
    frames_read: int = 0
    detections: int = 0
    accepted: int = 0
    rejected_low_confidence: int = 0
    rejected_invalid_plate: int = 0
    duplicates: int = 0
    last_error: str = ""
    reconnects: int = 0


class CameraWorker(threading.Thread):
    def __init__(self, camera: CameraConfig, alpr: ALPR, stop_event: threading.Event):
        super().__init__(name=f"camera-{camera.id}", daemon=True)
        self.camera = camera
        self.alpr = alpr
        self.stop_event = stop_event
        self.state = WorkerState()
        self.recent: Dict[str, float] = {}
        self._last_preview = 0.0
        self._last_heartbeat = 0.0

    # -- stream helpers ----------------------------------------------------

    def _source(self) -> str:
        """The stream URL, local file path or webcam index, cleaned up."""
        if self.camera.source_type == "video":
            source = (self.camera.video_path or self.camera.rtsp_url or "").strip()
        else:
            source = (self.camera.rtsp_url or "").strip()
        source = re.sub(r"\s+", "", source)
        if not source or source.isdigit():
            return source
        if not source.lower().startswith(("rtsp://", "rtmp://")):
            return source
        return merge_credentials(source, self.camera.username, self.camera.password)

    def _try_open_rtsp(
        self, source: str, transport: str
    ) -> Optional[cv2.VideoCapture]:
        """One open attempt that can never block the thread for more than 8 s."""
        os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = (
            f"rtsp_transport;{transport}|stimeout;5000000"
        )
        box: Dict[str, Any] = {}

        def attempt() -> None:
            cap = cv2.VideoCapture()
            opened = False
            try:
                opened = cap.open(
                    source,
                    cv2.CAP_FFMPEG,
                    [
                        cv2.CAP_PROP_OPEN_TIMEOUT_MSEC,
                        5000,
                        cv2.CAP_PROP_READ_TIMEOUT_MSEC,
                        5000,
                    ],
                )
            except Exception:
                opened = False
            if not opened:
                try:
                    cap.release()
                except Exception:
                    pass
                try:
                    cap = cv2.VideoCapture(source, cv2.CAP_FFMPEG)
                    opened = cap.isOpened()
                except Exception:
                    opened = False
            if not opened:
                try:
                    cap.release()
                except Exception:
                    pass
                return
            # Keep one frame only: the newest live frame, never a backlog.
            try:
                cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
            except Exception:
                pass
            box["cap"] = cap

        thread = threading.Thread(target=attempt, name="rtsp-open", daemon=True)
        thread.start()
        thread.join(8.0)
        if thread.is_alive():
            self.state.last_error = (
                f"RTSP open over {transport.upper()} did not finish in 8s. Retrying."
            )
            log(f"camera {self.camera.id}: {transport.upper()} open hung, abandoned")
            return None

        cap = box.get("cap")
        if cap is not None:
            if transport != "tcp":
                log(f"camera {self.camera.id}: connected over {transport.upper()}")
            return cap

        log(
            f"camera {self.camera.id}: {transport.upper()} connect failed, "
            "trying the next transport"
        )
        return None

    def _open_rtsp(self, source: str) -> Optional[cv2.VideoCapture]:
        """Open RTSP over TCP, then over UDP when TCP is refused."""
        problem = probe_rtsp_port(source)
        if problem:
            self.state.last_error = (
                f"RTSP port closed: {problem}. The IP Camera app is probably "
                "paused or stopped, or the phone moved to another network. "
                "Retrying every few seconds."
            )
            log(f"camera {self.camera.id}: {self.state.last_error}")
            return None

        for transport in ("tcp", "udp"):
            cap = self._try_open_rtsp(source, transport)
            if cap is not None:
                return cap

        self.state.last_error = (
            "RTSP handshake was refused over TCP and UDP. Start the IP Camera "
            "app, keep it open in the foreground, and check the port and path."
        )
        return None

    def _open(self) -> Optional[cv2.VideoCapture]:
        source = self._source()
        if not source:
            self.state.last_error = "Camera has no RTSP URL, video file or webcam index."
            return None

        if source.lower().startswith(("rtsp://", "rtmp://")):
            return self._open_rtsp(source)

        cap: Optional[cv2.VideoCapture] = None
        if source.isdigit():
            backend = cv2.CAP_DSHOW if os.name == "nt" else cv2.CAP_ANY
            cap = cv2.VideoCapture(int(source), backend)
            if not cap.isOpened():
                try:
                    cap.release()
                except Exception:
                    pass
                self.state.last_error = f"Webcam {source} did not open."
                return None
            return cap

        if not os.path.exists(source):
            self.state.last_error = f"Video file not found: {source}"
            return None

        # Local MP4s can hit an ffmpeg internal assertion in the threaded
        # decoder (libavcodec/pthread_frame.c). Disable async decoder threads
        # before opening so the worker stays alive instead of crashing.
        original = os.environ.get("OPENCV_FFMPEG_DECODER_ASYNC")
        os.environ["OPENCV_FFMPEG_DECODER_ASYNC"] = "0"
        try:
            cap = cv2.VideoCapture(source)
            if not cap.isOpened():
                try:
                    cap.release()
                except Exception:
                    pass
                self.state.last_error = f"Video file cannot be opened: {source}"
                return None
            return cap
        finally:
            if original is None:
                os.environ.pop("OPENCV_FFMPEG_DECODER_ASYNC", None)
            else:
                os.environ["OPENCV_FFMPEG_DECODER_ASYNC"] = original

    def _read_latest(self, cap: cv2.VideoCapture) -> Optional[np.ndarray]:
        """Drop queued frames, then return the newest one."""
        if not cap.grab():
            return None
        for _ in range(3):
            if not cap.grab():
                break
        ok, frame = cap.retrieve()
        return frame if ok else None

    # -- backend calls ----------------------------------------------------

    def _post_scan(self, plate: str, confidence: float, crop: Optional[np.ndarray],
                   frame: Optional[np.ndarray], raw_text: str) -> bool:
        payload = {
            "cameraId": self.camera.id,
            "plate": plate,
            "confidence": round(float(confidence), 4),
            "detectedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "engine": "fast-alpr",
            "rawText": raw_text,
            "cropImage": encode_jpeg(crop) if crop is not None else None,
            "frameImage": encode_jpeg(frame, 70) if frame is not None else None,
        }
        for attempt in (1, 2):
            try:
                response = HTTP.post(f"{API_URL}/api/anpr/worker/scans", json=payload, timeout=15)
                if response.status_code in (200, 201):
                    return True
                if response.status_code == 422:
                    self.state.rejected_invalid_plate += 1
                    log(f"camera {self.camera.id}: backend rejected plate {plate}: {response.text[:160]}")
                    return False
                log(f"camera {self.camera.id}: scan post failed HTTP {response.status_code}: {response.text[:160]}")
            except requests.RequestException as exc:
                log(f"camera {self.camera.id}: scan post error ({attempt}/2): {exc}")
            time.sleep(1.0)
        return False

    def _post_preview(self, frame: np.ndarray) -> None:
        encoded = encode_jpeg(frame, 70)
        if not encoded:
            return
        try:
            HTTP.post(
                f"{API_URL}/api/anpr/worker/frame",
                json={"cameraId": self.camera.id, "image": encoded},
                timeout=10,
            )
        except requests.RequestException:
            pass

    def _heartbeat(self, force: bool = False) -> None:
        now = time.time()
        if not force and now - self._last_heartbeat < 10:
            return
        self._last_heartbeat = now
        log(
            f"[SCANNING] Camera: {self.camera.name} | state={self.state.state} "
            f"frames={self.state.frames_read} accepted={self.state.accepted} "
            f"invalid={self.state.rejected_invalid_plate} "
            f"duplicates={self.state.duplicates} reconnects={self.state.reconnects}"
        )
        try:
            HTTP.post(
                f"{API_URL}/api/anpr/worker/heartbeat",
                json={
                    "cameraId": self.camera.id,
                    "state": self.state.state,
                    "lastFrameAt": self.state.last_frame_at,
                    "lastDetectionAt": self.state.last_detection_at,
                    "framesRead": self.state.frames_read,
                    "detections": self.state.detections,
                    "accepted": self.state.accepted,
                    "rejectedLowConfidence": self.state.rejected_low_confidence,
                    "rejectedInvalidPlate": self.state.rejected_invalid_plate,
                    "duplicates": self.state.duplicates,
                    "reconnects": self.state.reconnects,
                    "lastError": self.state.last_error,
                },
                timeout=5,
            )
        except requests.RequestException:
            pass

    # -- main loop ---------------------------------------------------------

    def run(self) -> None:
        """Open, stream and reconnect forever. Nothing here may kill the thread."""
        log(f"camera {self.camera.id} ({self.camera.name}) worker started")
        open_failures = 0
        try:
            while not self.stop_event.is_set():
                cap: Optional[cv2.VideoCapture] = None
                try:
                    cap = self._open()
                except Exception as exc:
                    self.state.last_error = f"Open error: {exc}"
                    log(f"camera {self.camera.id}: open error: {exc}")

                if cap is None:
                    self.state.state = "reconnecting"
                    self.state.reconnects += 1
                    if not self.state.last_error:
                        self.state.last_error = f"Cannot open {self._source()[:80]}"
                    try:
                        self._heartbeat(force=True)
                    except Exception:
                        pass
                    delay = min(30.0, RECONNECT_SECONDS * (2 ** min(open_failures, 4)))
                    open_failures += 1
                    log(f"camera {self.camera.id}: open failed, retry in {delay:.0f}s")
                    self.stop_event.wait(delay)
                    continue

                open_failures = 0
                self.state.state = "streaming"
                self.state.last_error = ""
                try:
                    self._heartbeat(force=True)
                except Exception:
                    pass
                log(f"camera {self.camera.id}: streaming {self._source()[:80]}")

                try:
                    self._stream_loop(cap)
                except Exception as exc:
                    self.state.last_error = f"Loop error: {exc}"
                    log(f"camera {self.camera.id}: loop error (recovering): {exc}")
                finally:
                    try:
                        cap.release()
                    except Exception:
                        pass

                self.state.reconnects += 1
                if not self.stop_event.is_set():
                    self.stop_event.wait(RECONNECT_SECONDS)
        except Exception as exc:  # last line of defence
            self.state.state = "error"
            self.state.last_error = f"Fatal loop error: {exc}"
            log(f"camera {self.camera.id}: fatal error: {exc}")
        finally:
            self.state.state = "stopped" if self.stop_event.is_set() else self.state.state
            log(f"camera {self.camera.id} worker stopped")

    def _stream_loop(self, cap: cv2.VideoCapture) -> None:
        is_video = self.camera.source_type == "video"
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        last_frame_at = time.time()

        while not self.stop_event.is_set():
            try:
                frame = self._read_latest(cap)
            except Exception as exc:
                frame = None
                self.state.last_error = f"Read error: {exc}"

            if frame is None:
                if time.time() - last_frame_at >= READ_TIMEOUT_SECONDS:
                    self.state.state = "reconnecting"
                    self.state.last_error = (
                        f"No frame for {READ_TIMEOUT_SECONDS:.0f}s"
                    )
                    try:
                        self._heartbeat(force=True)
                    except Exception:
                        pass
                    log(
                        f"camera {self.camera.id}: no frame for "
                        f"{READ_TIMEOUT_SECONDS:.0f}s, reopening stream"
                    )
                    return
                self.stop_event.wait(0.05)
                continue

            last_frame_at = time.time()
            self.state.frames_read += 1
            self.state.last_frame_at = last_frame_at

            prepared: Optional[np.ndarray] = None
            try:
                prepared = enhance(frame)
                self._process(prepared)
            except Exception as exc:
                self.state.last_error = f"Frame error: {exc}"
                log(f"camera {self.camera.id}: frame error (continuing): {exc}")

            now = time.time()
            if prepared is not None and now - self._last_preview >= PREVIEW_SECONDS:
                self._last_preview = now
                try:
                    self._post_preview(prepared)
                except Exception:
                    pass
            try:
                self._heartbeat()
            except Exception:
                pass

            if is_video and total_frames > 0:
                try:
                    position = int(cap.get(cv2.CAP_PROP_POS_FRAMES) or 0)
                    if position >= total_frames - 1:
                        cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                except Exception:
                    pass

            self.stop_event.wait(SAMPLE_SECONDS)

    def _process(self, frame: np.ndarray) -> None:
        """Detect plates, then read each padded crop.

        Two stages are used on purpose: reading the padded crop directly gave
        cleaner Indian plates than the one-shot helper, which cropped tighter.
        """
        try:
            with INFER_LOCK:
                detections = self.alpr.detector.predict(frame)
                best = None
                for detection in detections:
                    plate_crop = crop_plate(frame, getattr(detection, "bounding_box", None))
                    if plate_crop is None:
                        continue
                    ocr = self.alpr.ocr.predict(plate_crop)
                    if ocr is None:
                        continue
                    confidence = ocr_confidence(ocr)
                    if best is None or confidence > best[1]:
                        best = (getattr(ocr, "text", "") or "", confidence, detection, plate_crop)
        except Exception as exc:  # keep the stream alive on a model error
            self.state.last_error = f"Inference error: {exc}"
            log(f"camera {self.camera.id}: inference error: {exc}")
            return

        if best is None:
            return

        text, confidence, detection, crop = best
        self.state.detections += 1
        self.state.last_detection_at = time.time()

        if confidence < CONFIDENCE:
            self.state.rejected_low_confidence += 1
            return

        plate = validate_plate(text)
        if plate is None:
            self.state.rejected_invalid_plate += 1
            log(
                f"[SCANNING] Camera: {self.camera.name} | ignored "
                f"'{text}' ({confidence:.2f})"
            )
            return

        now = time.time()
        last_seen = self.recent.get(plate, 0.0)
        if now - last_seen < COOLDOWN_SECONDS:
            self.state.duplicates += 1
            return

        if self._post_scan(plate, confidence, crop, frame, text):
            self.recent[plate] = now
            self.state.accepted += 1
            log(
                f"[SCANNING] Camera: {self.camera.name} | "
                f"Detected: {plate} ({confidence:.2f})"
            )


# ---------------------------------------------------------------------------
# Supervisor
# ---------------------------------------------------------------------------

def acquire_single_instance_lock() -> Optional[Any]:
    """Hold an OS file lock so two workers never scan the same cameras.

    The lock is released by the OS when this process exits, so a crash never
    leaves a stale lock behind.
    """
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".anpr_worker.lock")
    try:
        handle = open(path, "a+")
    except OSError as exc:
        log(f"cannot open lock file ({exc}); continuing without the lock")
        return True
    try:
        if os.name == "nt":
            import msvcrt

            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        return None
    return handle


def fetch_cameras() -> List[CameraConfig]:
    response = HTTP.get(f"{API_URL}/api/anpr/worker/cameras", timeout=15)
    response.raise_for_status()
    payload = response.json()
    cameras: List[CameraConfig] = []
    for row in payload.get("cameras", []):
        cameras.append(
            CameraConfig(
                id=int(row["id"]),
                name=str(row.get("name") or f"Camera {row['id']}"),
                source_type=str(row.get("sourceType") or "rtsp"),
                rtsp_url=str(row.get("rtspUrl") or ""),
                video_path=str(row.get("videoPath") or ""),
                username=str(row.get("username") or ""),
                password=str(row.get("password") or ""),
                zone=str(row.get("zone") or ""),
                enabled=bool(row.get("enabled")),
            )
        )
    return cameras


def main() -> int:
    if not WORKER_TOKEN:
        print("[anpr] ANPR_WORKER_TOKEN is not set. Add it to .env and to this process.")
        return 1

    lock = acquire_single_instance_lock()
    if lock is None:
        log("another ANPR worker is already running; this copy exits now")
        return 2

    log(f"backend {API_URL}")
    log(f"models: detector={DETECTOR_MODEL} ocr={OCR_MODEL}")
    log("loading fast-alpr models (first run downloads weights)...")
    alpr = ALPR(detector_model=DETECTOR_MODEL, ocr_model=OCR_MODEL)
    log("models ready")

    stop_event = threading.Event()

    def handle_signal(_signum: int, _frame: Any) -> None:
        log("stop requested")
        stop_event.set()

    signal.signal(signal.SIGINT, handle_signal)
    signal.signal(signal.SIGTERM, handle_signal)

    workers: Dict[int, CameraWorker] = {}

    while not stop_event.is_set():
        try:
            cameras = fetch_cameras()
        except Exception as exc:
            log(f"cannot read cameras from backend: {exc}")
            stop_event.wait(CAMERA_REFRESH_SECONDS)
            continue

        try:
            wanted = {camera.id: camera for camera in cameras if camera.enabled}

            for camera_id in list(workers.keys()):
                if camera_id not in wanted:
                    log(f"camera {camera_id} disabled or removed, stopping worker")
                    workers[camera_id].stop_event.set()
                    workers.pop(camera_id, None)

            for camera_id, camera in wanted.items():
                existing = workers.get(camera_id)
                if existing and existing.is_alive():
                    existing.camera = camera
                    continue
                if existing:
                    # A dead thread must be replaced, not kept as a corpse.
                    log(f"camera {camera_id} worker thread is not alive, restarting it")
                worker = CameraWorker(camera, alpr, stop_event)
                workers[camera_id] = worker
                worker.start()

            log(f"monitoring {len(workers)} camera(s)")
        except Exception as exc:  # never let camera bookkeeping stop the loop
            log(f"camera refresh error (continuing): {exc}")

        stop_event.wait(CAMERA_REFRESH_SECONDS)

    for worker in workers.values():
        worker.stop_event.set()
    for worker in workers.values():
        worker.join(timeout=5)
    log("worker stopped")
    return 0


if __name__ == "__main__":
    sys.exit(main())
