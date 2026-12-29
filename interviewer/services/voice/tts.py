"""Text-to-speech: Kyutai Pocket TTS (code MIT, weights CC BY 4.0) in my voice, on the Mac CPU.

Pocket TTS makes one clip at a time and uses about 2 cores, so there is one worker process
per interview. Each keeps its own model and voice in memory and streams 16-bit PCM back.
"""

import asyncio
import multiprocessing as mp
import os
import struct
import threading
from collections.abc import AsyncIterator

SAMPLE_RATE = 24000  # Pocket TTS output, and also OpenAI's "pcm" format


def _worker_main(language: str, voice_path: str, jobs, chunks, stop) -> None:
    """Runs in its own process: wait for a text, stream its audio, repeat."""
    import torch
    from pocket_tts import TTSModel

    torch.set_num_threads(2)
    model = TTSModel.load_model(language=language)
    voice = model.get_state_for_audio_prompt(voice_path)
    for _ in model.generate_audio_stream(voice, "Warm up."):
        pass
    chunks.put(("ready", model.sample_rate))
    while True:
        text = jobs.get()
        stop.clear()
        for audio in model.generate_audio_stream(voice, text, stop=stop):
            chunks.put((audio.clamp(-1, 1) * 32767).to(torch.int16).numpy().tobytes())
        chunks.put(None)  # end of this clip


class _Worker:
    def __init__(self, ctx, language: str, voice_path: str, loop) -> None:
        self.jobs, chunks, self.stop = ctx.Queue(), ctx.Queue(), ctx.Event()
        self.out: asyncio.Queue = asyncio.Queue()
        self.process = ctx.Process(
            target=_worker_main,
            args=(language, voice_path, self.jobs, chunks, self.stop),
            daemon=True,
        )
        self.process.start()
        # One thread per worker moves chunks from the process into asyncio.
        threading.Thread(target=self._forward, args=(chunks, loop), daemon=True).start()

    def _forward(self, chunks, loop) -> None:
        while True:
            item = chunks.get()
            loop.call_soon_threadsafe(self.out.put_nowait, item)


class PocketPool:
    def __init__(self) -> None:
        self._workers: list[_Worker] = []
        self._free: asyncio.Queue[_Worker] = asyncio.Queue()
        self._tasks: set[asyncio.Task] = set()

    async def start(self) -> None:
        language = os.environ.get("TTS_LANGUAGE", "english_2026-10")
        voice = os.environ["TTS_VOICE"]
        count = int(os.environ.get("TTS_WORKERS", "3"))
        ctx, loop = mp.get_context("spawn"), asyncio.get_running_loop()
        self._workers = [_Worker(ctx, language, voice, loop) for _ in range(count)]
        for w in self._workers:
            tag, rate = await w.out.get()  # waits until that worker is loaded and warm
            if (tag, rate) != ("ready", SAMPLE_RATE):
                raise RuntimeError(f"unexpected worker start: {tag} {rate}")
            self._free.put_nowait(w)

    def close(self) -> None:
        for w in self._workers:
            w.process.terminate()

    async def speak(self, text: str, header: bytes = b"") -> AsyncIterator[bytes]:
        """Yields 16-bit PCM at 24 kHz. Stopping early cancels the generation."""
        w = await self._free.get()  # waits if every worker is busy
        done = False
        try:
            w.jobs.put(text)
            if header:
                yield header
            while (pcm := await w.out.get()) is not None:
                yield pcm
            done = True
        finally:
            if done:
                self._free.put_nowait(w)
            else:  # the caller stopped listening, e.g. the student interrupted
                w.stop.set()
                task = asyncio.get_running_loop().create_task(self._drain(w))
                self._tasks.add(task)
                task.add_done_callback(self._tasks.discard)

    async def _drain(self, w: _Worker) -> None:
        """Throw away what the worker already made, then free it."""
        while await w.out.get() is not None:
            pass
        self._free.put_nowait(w)


def wav_header(rate: int = SAMPLE_RATE) -> bytes:
    """WAV header for a stream whose length isn't known yet (sizes set to the maximum)."""
    fmt = struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16)
    return b"RIFF\xff\xff\xff\xffWAVEfmt " + fmt + b"data\xff\xff\xff\xff"