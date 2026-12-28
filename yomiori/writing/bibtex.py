"""读 .bib：每条文献的键、行号和字段，去掉 LaTeX 写法得到能比较的文字。"""
from __future__ import annotations

import re
import unicodedata

_LETTERS = {"i": "i", "j": "j", "o": "o", "O": "O", "l": "l", "L": "L", "ss": "ss", "ae": "ae", "AE": "AE", "oe": "oe", "OE": "OE", "aa": "a", "AA": "A"}
_ACCENTS = {"'": "\u0301", "`": "\u0300", "^": "\u0302", '"': "\u0308", "~": "\u0303", "=": "\u0304", ".": "\u0307",
            "c": "\u0327", "v": "\u030c", "u": "\u0306", "H": "\u030b", "k": "\u0328", "r": "\u030a"}


def plain(text: str) -> str:
    """{\\'\\i} → í、{S\\&P} → S&P、去掉分组用的花括号。"""
    text = re.sub(r"\\url\s*\{([^}]*)\}", r"\1", text)
    text = re.sub(r"\\(ss|ae|AE|oe|OE|aa|AA|[ijoOlL])(?![A-Za-z])\s*", lambda m: _LETTERS[m[1]], text)
    text = re.sub(r"\\(['`^\"~=.])\s*\{?\s*([A-Za-z])\s*\}?", lambda m: m[2] + _ACCENTS[m[1]], text)
    text = re.sub(r"\\([cvuHkr])(?:\s*\{\s*([A-Za-z])\s*\}|\s+([A-Za-z]))", lambda m: (m[2] or m[3]) + _ACCENTS[m[1]], text)
    text = re.sub(r"\\([&%$#_])", r"\1", text)
    text = re.sub(r"\\(?:l?dots)\b", "…", text)
    text = re.sub(r"\\[A-Za-z]+\s*", "", text)
    text = text.replace("~", " ").replace("---", "—").replace("--", "–").replace("``", "“").replace("''", "”")
    return unicodedata.normalize("NFC", " ".join(re.sub(r"[{}\\]", "", text).split()))


def _value(text: str, i: int) -> tuple[str, int]:
    """从 i 开始的一个字段值：{…}、"…"、裸词，可以用 # 接起来。"""
    parts = []
    while i < len(text):
        while i < len(text) and text[i].isspace():
            i += 1
        if i < len(text) and text[i] in '{"':
            quote, depth, start = text[i] == '"', 0, i + 1
            i += 1
            while i < len(text):
                c = text[i]
                if c == "\\":
                    i += 2
                    continue
                if c == "{":
                    depth += 1
                elif c == "}" and (depth or not quote):
                    if not depth:
                        break
                    depth -= 1
                elif c == '"' and quote and not depth:
                    break
                i += 1
            parts.append(text[start:i])
            i += 1
        else:
            m = re.compile(r"[^\s,#}]+").match(text, i)
            if not m:
                break
            parts.append(m[0])
            i = m.end()
        m = re.compile(r"\s*#").match(text, i)
        if not m:
            break
        i = m.end()
    return "".join(parts), i


def parse(text: str) -> list[dict]:
    """[{key, type, line, fields}]，字段值保持原样；@string、@comment 跳过。"""
    out = []
    for m in re.finditer(r"^[ \t]*@([A-Za-z]+)\s*[{(]\s*([^\s,{}()]+)\s*,", text, re.M):
        if m[1].lower() in ("string", "comment", "preamble"):
            continue
        fields, i = {}, m.end()
        while True:
            f = re.compile(r"[\s,]*([A-Za-z][\w\-]*)\s*=").match(text, i)
            if not f:
                break
            value, i = _value(text, f.end())
            fields.setdefault(f[1].lower(), value)
        out.append({"key": m[2], "type": m[1].lower(), "line": text.count("\n", 0, m.end(2)) + 1, "fields": fields})
    return out


def surnames(author: str) -> list[str]:
    names, parts, depth = [], [""], 0
    for word in author.split():  # 花括号里的 and 是机构名的一部分
        if word.lower() == "and" and not depth:
            parts.append("")
            continue
        depth += word.count("{") - word.count("}")
        parts[-1] = (parts[-1] + " " + word).strip()
    for name in parts:
        if name.startswith("{") and name.endswith("}"):  # 机构
            names.append(plain(name))
        elif "," in name:
            names.append(plain(name.split(",", 1)[0]))
        elif name:
            names.append(plain(name.split()[-1]))
    return names


def label(entry: dict) -> dict:
    """给界面看的一条：作者（年份）题目。"""
    f = entry["fields"]
    names = surnames(f.get("author", ""))
    who = names[0] + " et al." if len(names) > 2 else " & ".join(names)
    return {"key": entry["key"], "line": entry["line"], "title": plain(f.get("title", "")), "authors": who, "year": plain(f.get("year", ""))}
