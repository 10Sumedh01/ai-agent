from redis.exceptions import RedisError


async def test_liveness_is_independent_of_dependencies(client):
    response = await client.get("/health/live")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


async def test_readiness_checks_required_dependencies(client):
    response = await client.get("/health/ready")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ready",
        "dependencies": {"postgresql": "ok", "qdrant": "ok", "redis": "ok"},
    }


async def test_readiness_returns_service_unavailable_when_dependency_fails(
    client, fake_redis, monkeypatch
):
    async def unavailable():
        raise RedisError("redis is down")

    monkeypatch.setattr(fake_redis, "ping", unavailable)
    response = await client.get("/health/ready")

    assert response.status_code == 503
    assert response.json()["status"] == "not_ready"
    assert response.json()["dependencies"]["redis"] == "unavailable"
