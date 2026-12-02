"""Build the offline Playroom page and editable creator kit with Python 3 and Node."""
from io import BytesIO
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


script = Path(__file__).resolve()
kit = (script.parent / "source/playroom.html").is_file()
project = script.parent if kit else script.parent.parent
source = project / ("source" if kit else "dist")
guide = project / ("PLAYTEST.md" if kit else "docs/PLAYTEST.md")
output = project if kit else project.parent / "Launch Kit"
output.mkdir(parents=True, exist_ok=True)

scripts = ["playroom-engine.js", "playroom-review.js", "playroom.js"]
sources = {name: (source / name).read_text(encoding="utf-8")
           for name in ["playroom.html", "playroom.css", *scripts]}
page = sources["playroom.html"]


def replace_once(text, tag, replacement):
    if text.count(tag) != 1:
        raise ValueError(f"Expected one {tag} in playroom.html")
    return text.replace(tag, replacement)


style = sources["playroom.css"]
if "</style" in style.lower():
    raise ValueError("Inline CSS contains a closing style tag")
page = replace_once(page, '<link rel="stylesheet" href="playroom.css">', f"<style>\n{style}</style>")
inline = []
for name in scripts:
    js = sources[name]
    if "</script" in js.lower():
        raise ValueError(f"{name} contains a closing script tag")
    page = replace_once(page, f'<script src="{name}" defer></script>', "")
    inline.append(f"<script>\n{js}\n</script>")
page = replace_once(page, "</body>", "\n".join(inline) + "\n</body>")

# Build the example with this revision's actual public protocol.
sample = subprocess.check_output([
    "node", "--input-type=module", "-e",
    """import {pathToFileURL} from 'node:url';
       await import(pathToFileURL(process.argv[1]).href);
       const draft = PlayroomReview.makeStudy({title:'Carbon paper',mode:'ink',ink:'#284866',pace:0.85});
       console.log(JSON.stringify(draft, null, 2));""",
    str(source / "playroom-review.js"),
])
entries = {
    "index.html": page.encode("utf-8"),
    "PLAYTEST.md": guide.read_bytes(),
    "Carbon paper.study.json": sample,
    script.name: script.read_bytes(),
    **{f"source/{name}": contents.encode("utf-8") for name, contents in sources.items()},
}
archive = BytesIO()
with ZipFile(archive, "w") as bundle:
    for name, contents in sorted(entries.items()):
        entry = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
        entry.create_system = 3
        entry.external_attr = 0o100644 << 16
        bundle.writestr(entry, contents, compress_type=ZIP_DEFLATED, compresslevel=9)

with TemporaryDirectory(dir=output) as scratch:
    for name, data in [
        ("index.html" if kit else "Typescape Playroom.html", entries["index.html"]),
        ("Playroom Creator Kit.zip", archive.getvalue()),
    ]:
        staged = Path(scratch) / name
        staged.write_bytes(data)
        staged.replace(output / name)
        print(f"{name} ({len(data):,} bytes)")
