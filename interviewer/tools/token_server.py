"""Local LiveKit token server, to test a browser client against the agent on the PC.

Only for 127.0.0.1: never expose it. In the deployed app, backend/ will mint these tokens behind
sign-in and the voice-call quota (see "Going live in the app" in interviewer/AGENTS.md); this is
the same token, with no checks, for local tests.

Usage (PC, from interviewer/):
  uv run --env-file .env python -m uvicorn tools.token_server:app --port 8787

GET  /api/livekit-token  -> {"enabled": true, "needsCode": false}
POST /api/livekit-token  {"setup": {...}} -> {"serverUrl", "token", "room"}
"""

import json
import os
import uuid
from datetime import timedelta

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from livekit import api
from pydantic import BaseModel

app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],  # the app's dev server
    allow_methods=["GET", "POST"],
    allow_headers=["content-type"],
)


class TokenRequest(BaseModel):
    setup: dict = {}
    passcode: str = ""  # only the public function checks it


@app.get("/api/livekit-token")
def status() -> dict:
    return {"enabled": True, "needsCode": False}


@app.post("/api/livekit-token")
def token(req: TokenRequest) -> dict:
    metadata = json.dumps(req.setup)
    if len(metadata) > 8000:
        raise HTTPException(status_code=413, detail="setup too large")
    room = f"interview-{uuid.uuid4().hex[:8]}"
    jwt = (
        api.AccessToken(os.environ["LIVEKIT_API_KEY"], os.environ["LIVEKIT_API_SECRET"])
        .with_identity(f"student-{uuid.uuid4().hex[:8]}")
        .with_metadata(metadata)
        .with_ttl(timedelta(minutes=30))
        .with_grants(api.VideoGrants(room_join=True, room=room, can_publish=True,
                                     can_subscribe=True, can_publish_data=True))
        .to_jwt()
    )
    return {"serverUrl": os.environ["LIVEKIT_URL"], "token": jwt, "room": room}
