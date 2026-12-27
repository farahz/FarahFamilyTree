"""Convert the Farah family GEDCOM file into site data.

Output: www/data/family.json, the demo copy that is shown when the site has no AWS settings.
tools/import.mjs puts the same file into the database.

Usage:
  python tools/gedcom_to_data.py "Farah Family 480.ged"
  python tools/gedcom_to_data.py Farah-Family-799.ged 799 --strip-surname Farah

With a dataset key such as 799 the output is www/data/family-799.json.
--strip-surname drops a trailing family name ("Elias Farah" -> "Elias") so names read like the
Arabic dataset; it is only needed for files that repeat the surname on every person.
"""
import argparse
import json
import re
import sys
from collections import defaultdict, deque
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def parse_gedcom(path):
    indis, fams = {}, {}
    cur = None
    data = Path(path).read_bytes()
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:  # GEDCOM exports declared "CHAR ANSI"
        text = data.decode("cp1252")
    for raw in text.splitlines():
        parts = raw.strip().split(" ", 2)
        if len(parts) < 2:
            continue
        level = parts[0]
        if level == "0":
            cur = None
            if len(parts) == 3 and parts[2] == "INDI":
                cur = indis.setdefault(parts[1], {"id": parts[1], "name": "", "sex": "U"})
            elif len(parts) == 3 and parts[2] == "FAM":
                cur = fams.setdefault(parts[1], {"husb": None, "wife": None, "chil": []})
            continue
        if cur is None or level != "1":
            continue
        tag, val = parts[1], parts[2] if len(parts) == 3 else ""
        if tag == "NAME":
            cur["name"] = re.sub(r"\s+", " ", val.replace("/", " ")).strip()
        elif tag == "SEX":
            cur["sex"] = val if val in ("M", "F") else "U"
        elif tag == "HUSB":
            cur["husb"] = val
        elif tag == "WIFE":
            cur["wife"] = val
        elif tag == "CHIL":
            cur["chil"].append(val)
    return indis, fams


def num(gid):
    return int(re.sub(r"\D", "", gid))


def strip_surname(name, surname):
    words = name.split()
    for i in range(len(words) - 1, 0, -1):
        if words[i] == surname:
            del words[i]
            break
    return " ".join(words)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ged", nargs="?", default=str(ROOT / "Farah Family 480.ged"))
    ap.add_argument("key", nargs="?", default=None, help="dataset key, e.g. 799")
    ap.add_argument("--strip-surname", default=None)
    args = ap.parse_args()
    suffix = f"-{args.key}" if args.key else ""
    indis, fams = parse_gedcom(args.ged)
    if args.strip_surname:
        for i in indis.values():
            i["name"] = strip_surname(i["name"], args.strip_surname)

    father = {}
    for fam in fams.values():
        if fam["husb"]:
            for c in fam["chil"]:
                father[c] = fam["husb"]

    children = defaultdict(list)
    for c, f in father.items():
        children[f].append(c)

    # Parents before children so foreign keys resolve in order.
    roots = sorted((i for i in indis if i not in father), key=num)
    order, queue = [], deque(roots)
    while queue:
        gid = queue.popleft()
        order.append(gid)
        queue.extend(children[gid])

    persons = [
        {
            "id": num(g),
            "gedcom_id": g.strip("@"),
            "name": indis[g]["name"],
            "sex": indis[g]["sex"],
            "father_id": num(father[g]) if g in father else None,
        }
        for g in order
    ]

    (ROOT / "www" / "data").mkdir(exist_ok=True)
    (ROOT / "www" / "data" / f"family{suffix}.json").write_text(
        "[\n" + ",\n".join(json.dumps(p, ensure_ascii=False) for p in persons) + "\n]\n",
        encoding="utf-8",
    )

    print(f"{len(persons)} persons, {len(roots)} root(s): {[indis[r]['name'] for r in roots]}".encode("ascii", "replace").decode())
    depth = {}
    for g in order:
        depth[g] = depth[father[g]] + 1 if g in father else 1
    print("generations:", max(depth.values()))


if __name__ == "__main__":
    main()
