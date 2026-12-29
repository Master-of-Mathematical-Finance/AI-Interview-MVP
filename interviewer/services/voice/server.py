"""voice-server on the Mac, port 8090.

Now:   POST /v1/audio/transcriptions  speech-to-text, OpenAI-compatible
       POST /v1/audio/speech          text-to-speech, OpenAI-compatible
"""

import os
import secrets
from contextlib import asynccontextmanager
from typing import Annotated

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse, PlainTextResponse, StreamingResponse
from pydantic import BaseModel

from services.voice.stt import ParakeetSTT
from services.voice.tts import PocketPool, wav_header

load_dotenv(os.environ.get("VOICE_ENV_FILE", ".env"))
API_KEY = os.environ["VOICE_API_KEY"]

stt = ParakeetSTT()
tts = PocketPool()


@asynccontextmanager
async def lifespan(app: FastAPI):
    await stt.load()  # load and warm up before accepting the first request
    await tts.start()
    yield
    tts.close()


app = FastAPI(title="voice-server", lifespan=lifespan)


def check_key(authorization: Annotated[str, Header()] = "") -> None:
    """Same rule as llama-server: 'Authorization: Bearer <key>'."""
    if not secrets.compare_digest(authorization.encode(), f"Bearer {API_KEY}".encode()):
        raise HTTPException(status_code=401, detail="Invalid API key")


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


@app.post("/v1/audio/transcriptions", dependencies=[Depends(check_key)])
async def transcriptions(
    file: Annotated[UploadFile, File()],
    model: Annotated[str, Form()] = "parakeet",  # accepted for OpenAI compatibility, ignored
    language: Annotated[str | None, Form()] = None,  # ignored: Parakeet v3 detects it
    response_format: Annotated[str, Form()] = "json",
):
    try:
        text, seconds = await stt.transcribe(await file.read())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    headers = {"x-stt-seconds": f"{seconds:.3f}"}
    if response_format == "text":
        return PlainTextResponse(text, headers=headers)
    return JSONResponse({"text": text}, headers=headers)


class SpeechRequest(BaseModel):
    input: str
    model: str = "pocket"  # accepted for OpenAI compatibility, ignored
    voice: str = "interviewer"  # same: there is one voice
    response_format: str = "pcm"


@app.post("/v1/audio/speech", dependencies=[Depends(check_key)])
async def speech(req: SpeechRequest):
    if req.response_format not in ("pcm", "wav"):
        raise HTTPException(status_code=400, detail="response_format must be pcm or wav")
    wav = req.response_format == "wav"
    return StreamingResponse(
        tts.speak(req.input, header=wav_header() if wav else b""),
        media_type="audio/wav" if wav else "audio/pcm",
    )