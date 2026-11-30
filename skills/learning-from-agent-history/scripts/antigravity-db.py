"""Read Antigravity SQLite metadata and database-only user steps. Never writes databases."""
import json
import pathlib
import sqlite3
import sys


def fields(data):
    pos = 0
    def varint():
        nonlocal pos
        value = shift = 0
        while pos < len(data) and shift < 70:
            byte = data[pos]; pos += 1
            value |= (byte & 127) << shift
            if not byte & 128:
                return value
            shift += 7
        raise ValueError('invalid protobuf varint')
    while pos < len(data):
        key = varint(); number, wire = key >> 3, key & 7
        if not number: raise ValueError('invalid field')
        if wire == 0: value = varint()
        elif wire == 2:
            size = varint()
            if size > len(data) - pos: raise ValueError('truncated field')
            value = data[pos:pos + size]; pos += size
        elif wire in (1, 5):
            size = 8 if wire == 1 else 4
            if size > len(data) - pos: raise ValueError('truncated field')
            value = data[pos:pos + size]; pos += size
        else: raise ValueError('unknown wire type')
        yield number, wire, value


def get(data, number, wire=2):
    return next((v for n, w, v in fields(data) if n == number and w == wire), None)


def decode_step(blob):
    user = get(blob, 19)
    content = get(user, 2) if user else None
    if not content: return None, None
    message = content.decode('utf-8')
    meta = get(blob, 5)
    stamp = get(meta, 1) if meta else None
    seconds = get(stamp, 1, 0) if stamp else None
    return message, seconds


def connect(path):
    return sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=2)


def main(base):
    base = pathlib.Path(base)
    result = {'workspaces': {}, 'database_sessions': {}, 'errors': 0, 'unsupported_steps': 0}
    summary = base / 'conversation_summaries.db'
    if summary.is_file():
        try:
            with connect(summary) as db:
                for conv, uris in db.execute('SELECT conversation_id, workspace_uris FROM conversation_summaries'):
                    try: values = json.loads(uris)
                    except (ValueError, TypeError): values = []
                    result['workspaces'][conv] = values if isinstance(values, list) else []
        except sqlite3.Error: result['errors'] += 1
    directory = base / 'conversations'
    if directory.is_dir():
        for path in directory.glob('*.db'):
            try:
                entries = []
                with connect(path) as db:
                    for idx, blob in db.execute('SELECT idx, step_payload FROM steps WHERE step_type = 14 ORDER BY idx'):
                        try:
                            message, timestamp = decode_step(blob)
                            if message and timestamp: entries.append({'index':idx, 'text': message, 'time': timestamp})
                            else:
                                result['unsupported_steps'] += 1
                                entries.append({'index': idx, 'unsupported': True})
                        except (ValueError, UnicodeError, TypeError):
                            result['unsupported_steps'] += 1
                            entries.append({'index': idx, 'unsupported': True})
                result['database_sessions'][path.stem] = entries
            except sqlite3.Error: result['errors'] += 1
    print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main(sys.argv[1])
