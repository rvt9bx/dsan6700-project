"""The example environment files: complete, valid, and free of secrets."""

import re
from pathlib import Path

import pytest
from dotenv import dotenv_values

from movierec.config import Settings

ROOT = Path(__file__).parent.parent
PROFILES = [ROOT / ".env.example", ROOT / ".env.deploy.example"]
SECRETS = ["TMDB_API_KEY", "METRICS_TOKEN", "GRAFANA_ADMIN_PASSWORD"]


def listed_names(path: Path) -> set[str]:
    """Every NAME the file lists, whether set (NAME=...) or shown with its default (# NAME=...)."""
    return set(
        re.findall(r"^(?:# )?([A-Z][A-Z0-9_]*)=", path.read_text(), re.MULTILINE)
    )


@pytest.mark.parametrize("path", PROFILES, ids=lambda p: p.name)
def test_every_setting_is_listed(path):
    missing = {name.upper() for name in Settings.model_fields} - listed_names(path)

    assert not missing, f"{path.name} does not list {sorted(missing)}"


@pytest.mark.parametrize("path", PROFILES, ids=lambda p: p.name)
def test_the_profile_is_valid_settings(path):
    # A copy of the file as .env must start: every value passes the settings' validators
    Settings(_env_file=path)  # type: ignore[call-arg]


@pytest.mark.parametrize("path", PROFILES, ids=lambda p: p.name)
def test_no_secret_has_a_value(path):
    values = dotenv_values(path)

    for name in SECRETS:
        assert name in values, f"{path.name} does not list {name}"
        assert not values[name], f"{path.name} has a value for the secret {name}"


def test_the_deploy_profile_lists_every_variable_compose_reads():
    compose = (ROOT / "compose.yml").read_text()
    used = set(re.findall(r"\$\{([A-Z][A-Z0-9_]*)", compose))

    missing = used - listed_names(ROOT / ".env.deploy.example")

    assert not missing, f".env.deploy.example does not list {sorted(missing)}"
