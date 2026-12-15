"""Health checks (#229): GET /health says the API process is alive, GET
/health/ready whether the database, Redis and the worker are usable."""


async def test_health_is_ok_without_auth_or_details(client):
    r = await client.get("/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok"}
