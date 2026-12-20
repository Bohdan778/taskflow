"""What a task attachment may be (#258): the checks a file passes before it
is stored. Pure functions, no database.

A file is accepted only if its extension is on the list below and its
first bytes (and, for the zip-based formats, its table of contents) are
what that format starts with. The content type stored and sent back comes
from this list, never from the client. Not accepted: anything executable or
that a browser would run (html, svg, js), archives, and Office files with
macros (.docm and the like, an OOXML file that carries vbaProject.bin, or
an OpenDocument file with LibreOffice Basic or script macros, #332),
RTF files with an embedded or linked OLE object (#333), and the legacy
binary formats (.doc, .xls, .ppt, #262): they can hold macros too (VBA,
Excel 4.0 macro sheets, a PowerPoint project packed into the document
stream) that a signature check cannot see, so the user is asked to save
the file in the current format instead.

Zip files are read through their central directory only: no entry is
decompressed except an OpenDocument's mimetype, which is read at most
MIMETYPE_MAX bytes, so a zip bomb costs nothing."""

import io
import re
import unicodedata
import zipfile
from collections.abc import Callable
from dataclasses import dataclass

MAX_SIZE = 10 * 1024 * 1024  # bytes, per file
MAX_PER_TASK = 20
FILENAME_MAX = 255  # task_attachments.filename is String(255)
MIMETYPE_MAX = 100

OLE2 = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"  # how .doc, .xls and .ppt start
ZIP = b"PK\x03\x04"


class InvalidFile(ValueError):
    """The file is not one that may be attached; the message says why."""


def _starts(*signatures: bytes) -> Callable[[bytes], bool]:
    return lambda data: data.startswith(signatures)


def _zip_names(data: bytes) -> list[str] | None:
    if not data.startswith(ZIP):
        return None
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            return archive.namelist()
    except (zipfile.BadZipFile, ValueError, OSError):
        return None


def _ooxml(folder: str) -> Callable[[bytes], bool]:
    """A Word, Excel or PowerPoint file of 2007 and later: a zip with
    [Content_Types].xml and its part folder, and no macro project."""

    def check(data: bytes) -> bool:
        names = _zip_names(data)
        if names is None or "[Content_Types].xml" not in names:
            return False
        if any(name.lower().endswith("vbaproject.bin") for name in names):
            raise InvalidFile("Files with macros cannot be attached")
        return any(name.startswith(folder) for name in names)

    return check


# Folders where an OpenDocument file keeps its macros (#332): Basic modules
# and dialogs under Basic/, Python, JavaScript and BeanShell under Scripts/.
# An object embedded in the document (Object 1/...) can have its own.
_ODF_MACRO_FOLDERS = frozenset({"basic", "scripts"})


def _has_odf_macros(names: list[str]) -> bool:
    """Whether any entry lies inside a macro folder, at any depth. Read from
    the names alone: the folder entry is enough, its contents do not matter."""
    for name in names:
        folders = name.replace("\\", "/").lower().split("/")[:-1]
        if _ODF_MACRO_FOLDERS.intersection(folders):
            return True
    return False


def _opendocument(mimetype: str) -> Callable[[bytes], bool]:
    """An OpenDocument file: a zip whose "mimetype" entry names the type,
    and no macros."""

    def check(data: bytes) -> bool:
        names = _zip_names(data)
        if names is None or "mimetype" not in names:
            return False
        if _has_odf_macros(names):
            raise InvalidFile("Files with macros cannot be attached")
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                with archive.open("mimetype") as entry:
                    found = entry.read(MIMETYPE_MAX)
        except (zipfile.BadZipFile, ValueError, OSError, RuntimeError):
            return False
        return found == mimetype.encode()

    return check


# A control word that starts with "obj", in any case. Matched anywhere, even
# after another backslash: telling an escaped "\\" from the last raw byte of
# \bin data before a control word would take a full RTF parser.
_RTF_OBJECT_WORD = re.compile(rb"\\[Oo][Bb][Jj]")


def _rtf(data: bytes) -> bool:
    """An RTF file with no OLE object in it (#333). Every control word of an
    embedded or linked object starts with "obj" (\\object, \\objemb, \\objdata,
    \\objlink and the rest), so any such word refuses the file, whatever its
    case and wherever it stands (in \\bin data or after an escaped backslash
    too, so the text "\\\\object" is refused as well). Pictures (\\pict) and
    Word's \\datastore, the store of custom XML that Word writes into most
    files it saves, are not objects and pass."""
    if not data.startswith(b"{\\rtf"):
        return False
    # RTF readers skip CR and LF, and some skip NUL; Word may do so inside a
    # control word too, so look through them. A backslash, a line break and
    # then "object" is refused as well.
    if _RTF_OBJECT_WORD.search(data.translate(None, b"\r\n\x00")):
        raise InvalidFile(
            "Files with embedded objects cannot be attached: "
            "remove the object, or save the file as .pdf or .docx"
        )
    return True


def _text(data: bytes) -> bool:
    """UTF-8 text (a BOM is fine) without NUL bytes."""
    if b"\x00" in data:
        return False
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


@dataclass(frozen=True)
class Kind:
    content_type: str
    check: Callable[[bytes], bool]


_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
_PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
_ODT = "application/vnd.oasis.opendocument.text"
_ODS = "application/vnd.oasis.opendocument.spreadsheet"
_ODP = "application/vnd.oasis.opendocument.presentation"

KINDS: dict[str, Kind] = {
    "pdf": Kind("application/pdf", _starts(b"%PDF-")),
    "docx": Kind(_DOCX, _ooxml("word/")),
    "xlsx": Kind(_XLSX, _ooxml("xl/")),
    "pptx": Kind(_PPTX, _ooxml("ppt/")),
    "odt": Kind(_ODT, _opendocument(_ODT)),
    "ods": Kind(_ODS, _opendocument(_ODS)),
    "odp": Kind(_ODP, _opendocument(_ODP)),
    "rtf": Kind("application/rtf", _rtf),
    "txt": Kind("text/plain; charset=utf-8", _text),
    "csv": Kind("text/csv; charset=utf-8", _text),
    "md": Kind("text/markdown; charset=utf-8", _text),
    "png": Kind("image/png", _starts(b"\x89PNG\r\n\x1a\n")),
    "jpg": Kind("image/jpeg", _starts(b"\xff\xd8\xff")),
    "jpeg": Kind("image/jpeg", _starts(b"\xff\xd8\xff")),
    "gif": Kind("image/gif", _starts(b"GIF87a", b"GIF89a")),
    "webp": Kind("image/webp", lambda data: data[:4] == b"RIFF" and data[8:12] == b"WEBP"),
}

ALLOWED_EXTENSIONS = tuple(sorted(KINDS))

# The legacy binary formats and the format to save them in instead (#262).
LEGACY_OFFICE = {"doc": "docx", "xls": "xlsx", "ppt": "pptx"}


def clean_filename(raw: str) -> str:
    """The name to store: the last part of any path, without control or
    format characters, trimmed; at most FILENAME_MAX characters with the
    extension kept. Raises InvalidFile if nothing usable is left."""
    name = raw.replace("\\", "/").rsplit("/", 1)[-1]
    name = "".join(ch for ch in name if unicodedata.category(ch)[0] != "C").strip()
    name = name.strip(". ")
    if not name or "." not in name:
        raise InvalidFile("The file name needs an extension, such as .pdf")
    if len(name) > FILENAME_MAX:
        stem, ext = name.rsplit(".", 1)
        name = f"{stem[: FILENAME_MAX - len(ext) - 1]}.{ext}"
    return name


def extension(filename: str) -> str:
    return filename.rsplit(".", 1)[-1].lower()


def check_file(filename: str, data: bytes) -> str:
    """The content type to store for this file. Raises InvalidFile if the
    file is empty, too big, of a type not on the list (a legacy Office
    format among them), or not what its extension says."""
    if not data:
        raise InvalidFile("The file is empty")
    if len(data) > MAX_SIZE:
        raise InvalidFile(f"The file is bigger than {MAX_SIZE // (1024 * 1024)} MB")
    ext = extension(filename)
    if ext in LEGACY_OFFICE:
        raise InvalidFile(
            f"Old .{ext} files can carry macros that cannot be checked: "
            f"save the file as .{LEGACY_OFFICE[ext]} and attach that"
        )
    kind = KINDS.get(ext)
    if kind is None:
        raise InvalidFile("This type of file cannot be attached")
    if not kind.check(data):
        raise InvalidFile(f"The file is not a valid .{ext} file")
    return kind.content_type
