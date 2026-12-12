from fastapi import FastAPI, Request

app = FastAPI(title="Vercel Routing Probe")


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok", "probe": "single-module"}


@app.api_route("/api/{rest_of_path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
async def echo_api_path(rest_of_path: str, request: Request) -> dict[str, object]:
    return {
        "method": request.method,
        "received_path": request.url.path,
        "rest_of_path": rest_of_path,
    }