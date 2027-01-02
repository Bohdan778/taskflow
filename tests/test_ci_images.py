"""The base images of CI (#426) come from this repository's own copies in
GHCR: public registries limit pulls by IP address, and GitHub's runners share
theirs with other projects. These tests keep the list of copies complete and
run the scripts against a stand-in for docker."""

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
WORKFLOWS = sorted((ROOT / ".github" / "workflows").glob("*.yml"))
SCRIPTS = ROOT / "scripts" / "images"
COPIES = "ghcr.io/bohdan778/taskflow-ci-images"
ECR = "public.ecr.aws/docker/library"
HUB = "docker.io/library"


def _text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _copied() -> set[str]:
    lines = _text(SCRIPTS / "base.txt").splitlines()
    return {line for line in lines if line and not line.startswith("#")}


def _used() -> set[str]:
    """The images that docker-compose*.yml and the Dockerfiles name."""
    found = set()
    for path in ROOT.glob("docker-compose*.yml"):
        found |= set(re.findall(r"^\s+image: ([a-z][\w./-]*:[\w.-]+)$", _text(path), re.M))
    for path in (ROOT / "Dockerfile", ROOT / "frontend" / "Dockerfile"):
        found |= set(re.findall(r"^FROM (?:--\S+ )*([\w./-]+:[\w.-]+)", _text(path), re.M))
    return found


def test_every_image_of_compose_and_the_dockerfiles_is_copied():
    used = _used()
    assert {"postgres:16", "python:3.11-slim", "caddy:2.11-alpine"} <= used  # they were found
    # Mailpit is for local work (--profile mail): CI has scripts/mail_sink.py.
    assert {image for image in used if not image.startswith("axllent/mailpit:")} == _copied()


def test_workflows_name_no_other_registry():
    for path in WORKFLOWS:
        # Not the comments: they may explain a registry or a command.
        text = re.sub(r"^\s*#.*$", "", _text(path), flags=re.M)
        assert "public.ecr.aws" not in text, path.name
        assert "docker pull" not in text, path.name  # scripts/images/pull.sh does it


def test_service_images_are_copies_that_exist():
    services = re.findall(r"^\s+image: (\S+)$", _text(ROOT / ".github/workflows/ci.yml"), re.M)
    assert len(services) == 3  # postgres of tests and e2e, redis of e2e
    assert set(services) <= {f"{COPIES}:{image.replace(':', '-')}" for image in _copied()}


def test_images_pulled_by_name_are_copied():
    pulled = set()
    for path in WORKFLOWS:
        for args in re.findall(r"scripts/images/pull\.sh (.+)$", _text(path), re.M):
            pulled |= set(args.split())
    assert pulled == _copied()


def _jobs(path: Path) -> dict[str, str]:
    """The text of each job of a workflow, without comments."""
    text = re.sub(r"^\s*#.*$", "", _text(path), flags=re.M).partition("\njobs:\n")[2]
    parts = re.split(r"^  ([\w-]+):$", text, flags=re.M)
    return dict(zip(parts[1::2], parts[2::2], strict=True))


def test_each_job_pulls_the_images_it_builds_from_and_runs():
    # A job that forgets one takes it from Docker Hub, and nothing says so.
    pulled = {}
    for path in WORKFLOWS:
        for job, text in _jobs(path).items():
            if re.search(r"\bdocker\b.*\b(build|up|run|create)\b", text):
                args = " ".join(re.findall(r"scripts/images/pull\.sh (.+)$", text, re.M))
                pulled[path.name, job] = {image.partition(":")[0] for image in args.split()}
    # By hand: an image that is new in compose or a Dockerfile goes to each job
    # that needs it.
    backend, frontend = {"python"}, {"node", "nginx"}
    assert pulled == {
        ("ci.yml", "backend-image"): backend,
        ("ci.yml", "frontend-image"): frontend,
        ("ci.yml", "worker-compose"): backend | {"postgres", "redis"},
        ("ci.yml", "prod-compose"): backend | frontend | {"postgres", "redis", "caddy"},
        ("images.yml", "backend"): backend,
        ("images.yml", "frontend"): frontend,
    }


# --- The scripts ------------------------------------------------------------------


@pytest.fixture
def run(tmp_path):
    """Run a script with a stand-in for docker that writes down its calls and
    fails to pull any reference that contains a word of `refused`. GHCR has the
    copies that contain a word of `existing`; asked about another, it says
    `answer`."""
    sh = shutil.which("sh")
    if sh is None:
        pytest.skip("no sh here")
    log = tmp_path / "calls"
    fake = tmp_path / "bin" / "docker"
    fake.parent.mkdir()
    fake.write_text(
        "#!/bin/sh\n"
        'echo "$*" >> "$CALLS"\n'
        'for word in $REFUSED; do case "$*" in pull*"$word"*) exit 1;; esac; done\n'
        'case "$*" in "manifest inspect "*) ;; *) exit 0;; esac\n'
        'for word in $EXISTING; do case "$*" in *"$word"*) exit 0;; esac; done\n'
        'echo "$ANSWER" >&2\n'
        "exit 1\n",
        encoding="utf-8",
        newline="\n",
    )
    fake.chmod(0o755)

    def run(
        script: str,
        *images: str,
        refused: str = "",
        existing: str = "",
        answer: str = "manifest unknown",  # what docker says of a tag that GHCR does not have
    ):
        log.write_text("")
        env = os.environ | {
            "PATH": f"{fake.parent}{os.pathsep}{os.environ['PATH']}",
            "CALLS": log.as_posix(),
            "REFUSED": refused,
            "EXISTING": existing,
            "ANSWER": answer,
        }
        done = subprocess.run(
            [sh, (SCRIPTS / script).as_posix(), *images],
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        return done, log.read_text().splitlines()

    return run


def test_copy_takes_the_image_from_ecr_and_pushes_it(run):
    done, calls = run("copy.sh", "postgres:16")
    assert done.returncode == 0, done.stderr
    assert calls[0] == f"pull --platform linux/amd64 {ECR}/postgres:16"
    assert calls[-1] == f"push {COPIES}:postgres-16"
    assert not any(HUB in call for call in calls)


def test_copy_falls_back_to_docker_hub(run):
    done, calls = run("copy.sh", "postgres:16", refused="public.ecr.aws")
    assert done.returncode == 0, done.stderr
    assert any(call.startswith("pull") and f"{HUB}/postgres:16" in call for call in calls)
    assert f"push {COPIES}:postgres-16" in calls


def test_copy_that_fails_leaves_the_old_one_and_does_the_rest(run):
    done, calls = run("copy.sh", "postgres:16", "redis:7-alpine", refused="postgres")
    assert done.returncode == 1  # someone has to see it
    assert "::error" in done.stdout and "postgres:16" in done.stdout
    assert [call for call in calls if call.startswith("push")] == [f"push {COPIES}:redis-7-alpine"]


def test_copy_of_the_missing_leaves_the_copies_that_exist(run):
    # A branch: main's CI and the production images use the existing copies.
    done, calls = run(
        "copy.sh", "--missing", "postgres:16", "redis:8-alpine", existing="postgres-16"
    )
    assert done.returncode == 0, done.stderr
    assert not any(call.startswith("pull") and "postgres" in call for call in calls)
    assert [call for call in calls if call.startswith("push")] == [f"push {COPIES}:redis-8-alpine"]


def test_copy_of_the_missing_pushes_nothing_when_ghcr_does_not_answer(run):
    # The copy may be there: a branch would replace it.
    done, calls = run("copy.sh", "--missing", "postgres:16", answer="503 Service Unavailable")
    assert done.returncode == 1
    assert "::error" in done.stdout and "503 Service Unavailable" in done.stdout
    assert not any(call.startswith(("pull", "push")) for call in calls)


def test_only_main_replaces_the_copies_that_exist():
    text = _text(ROOT / ".github/workflows/ci-images.yml")
    assert "MISSING: ${{ github.ref != 'refs/heads/main' && '--missing' || '' }}" in text
    assert "scripts/images/copy.sh $MISSING " in text


def test_branches_do_not_cancel_each_others_copying():
    # GitHub keeps one waiting run in a group and cancels the others.
    text = _text(ROOT / ".github/workflows/ci-images.yml")
    assert "group: ci-images-${{ github.ref }}\n" in text


@pytest.mark.parametrize("option", [(), ("--missing",)])
def test_copy_without_images_is_an_error(run, option):
    # The list was moved or is empty: a green run would hide it.
    done, calls = run("copy.sh", *option)
    assert done.returncode == 1
    assert "::error" in done.stdout
    assert calls == []


def test_pull_takes_the_copy_under_its_docker_hub_name(run):
    done, calls = run("pull.sh", "postgres:16", "redis:7-alpine")
    assert done.returncode == 0, done.stderr
    assert calls == [
        f"pull {COPIES}:postgres-16",
        f"tag {COPIES}:postgres-16 postgres:16",
        f"pull {COPIES}:redis-7-alpine",
        f"tag {COPIES}:redis-7-alpine redis:7-alpine",
    ]


def test_pull_goes_to_ecr_for_an_image_without_a_copy(run):
    # A pull request that changes a version, or one from a fork.
    done, calls = run("pull.sh", "postgres:17", refused="ghcr.io")
    assert done.returncode == 0, done.stderr
    assert "::warning" in done.stdout
    assert calls[-2:] == [f"pull {ECR}/postgres:17", f"tag {ECR}/postgres:17 postgres:17"]


def test_pull_fails_when_no_registry_has_the_image(run):
    done, calls = run("pull.sh", "postgres:16", "redis:7-alpine", refused="postgres")
    assert done.returncode != 0
    assert not any("redis" in call for call in calls)
