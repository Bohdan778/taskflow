"""Write the API's OpenAPI schema to a file, without starting the server.

Usage (from the repo root):
    python -m scripts.export_openapi frontend/openapi.json

Needs the usual settings (.env or env vars) because importing the app loads them;
no database connection is made. The frontend generates its API types from this file
(`npm run gen:api` in frontend/).
"""

import json
import sys
from pathlib import Path

from app.main import app


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("usage: python -m scripts.export_openapi <output.json>")
    out = Path(sys.argv[1])
    schema = json.dumps(app.openapi(), indent=2, ensure_ascii=False) + "\n"
    out.write_text(schema, encoding="utf-8", newline="\n")  # same bytes on every OS
    print(f"OpenAPI schema written to {out}")


if __name__ == "__main__":
    main()
