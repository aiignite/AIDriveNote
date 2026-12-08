"""Note routers."""
from app.routers.note.audio import router as audio_router
from app.routers.note.blocks import router as blocks_router
from app.routers.note.capture import router as capture_router
from app.routers.note.comments import router as comments_router
from app.routers.note.discovery import router as discovery_router
from app.routers.note.intelligence import router as intelligence_router
from app.routers.note.note import router as note_router
from app.routers.note.spaces import router as spaces_router

# app.main imports note_router directly. Append standalone routes without the
# /notes prefix so /daily, /captures and /tasks remain the public API paths.
note_router.routes.extend(capture_router.routes)
note_router.routes.extend(discovery_router.routes)
note_router.routes.extend(spaces_router.routes)
note_router.routes.extend(audio_router.routes)
router = note_router

__all__ = [
    "audio_router",
    "blocks_router",
    "capture_router",
    "comments_router",
    "discovery_router",
    "intelligence_router",
    "note_router",
    "router",
    "spaces_router",
]
