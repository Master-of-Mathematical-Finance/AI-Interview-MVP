"""Speech-to-text: NVIDIA Parakeet TDT 0.6B v3 (CC BY 4.0) on the Mac CPU, through onnx-asr (MIT).

On the CPU on purpose: on the GPU it waits behind the LLM (0.83 s for 10 s of audio under load).
"""

import asyncio
import io
import os
import time
import wave
from concurrent.futures import ThreadPoolExecutor

import numpy as np

MODEL_ID = "nemo-parakeet-tdt-0.6b-v3"
PAD_SECONDS = 0.5  # silence added on both sides: the model drops words cut off at the edges


class ParakeetSTT:
    def __init__(self) -> None:
        # One request at a time; ONNX Runtime already spreads each one over several cores.
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="stt")
        self._model = None

    async def load(self) -> None:
        await asyncio.get_running_loop().run_in_executor(self._pool, self._load)

    async def transcribe(self, wav_bytes: bytes) -> tuple[str, float]:
        """Returns (text, seconds spent). Raises ValueError if it isn't 16-bit PCM WAV."""
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(self._pool, self._transcribe, wav_bytes)

    def _load(self) -> None:
        import onnx_asr

        # Read here, not at import time: server.py loads the .env file after its imports.
        quant = os.environ.get("STT_QUANT", "fp32")  # fp32: more accurate. int8: ~2.5x faster.
        self._model = onnx_asr.load_model(
            MODEL_ID,
            quantization=None if quant == "fp32" else quant,
            providers=["CPUExecutionProvider"],
        )
        self._model.recognize(np.zeros(16000, np.float32), sample_rate=16000)  # warm-up

    def _transcribe(self, wav_bytes: bytes) -> tuple[str, float]:
        start = time.perf_counter()
        samples, rate = _read_wav(wav_bytes)
        pad = np.zeros(int(PAD_SECONDS * rate), np.float32)
        text = self._model.recognize(np.concatenate([pad, samples, pad]), sample_rate=rate)
        return text.strip(), time.perf_counter() - start


def _read_wav(data: bytes) -> tuple[np.ndarray, int]:
    """16-bit PCM WAV bytes -> mono float32 samples in [-1, 1], plus the sample rate."""
    try:
        with wave.open(io.BytesIO(data)) as w:
            if w.getsampwidth() != 2:
                raise ValueError("expected 16-bit PCM WAV")
            rate, channels = w.getframerate(), w.getnchannels()
            pcm = np.frombuffer(w.readframes(w.getnframes()), np.int16)
    except (wave.Error, EOFError) as e:
        raise ValueError(f"not a WAV file: {e}") from e
    samples = pcm.astype(np.float32) / 32768
    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1)
    return samples, rate