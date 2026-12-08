from app.routers.ai.agents import router as agents_router
from fastapi import APIRouter

from app.routers.ai.completion import router as completion_router
from app.routers.ai.inline import router as inline_router
from app.routers.ai.platform import router as platform_router
from app.routers.ai.qa import router as qa_router

router = APIRouter()
router.include_router(platform_router)
router.include_router(agents_router)
router.include_router(completion_router)
router.include_router(inline_router)
router.include_router(qa_router)

__all__ = ["router"]
