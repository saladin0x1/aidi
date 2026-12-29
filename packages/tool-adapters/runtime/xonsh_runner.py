"""Aïdi xonsh runner: parse once, report the structure, run only that tree.

One command per process. Protocol, with JSON lines:

  stdin line 1 -> {"command": "<xonsh source>"}
  fd 3         <- {"type": "analysis", "ok": true, "xonsh": "<version>", "statements": [...]}
                  or {"type": "analysis", "ok": false, "error": "<message>"}
  stdin line 2 -> {"run": true} or {"run": false}
  fd 3         <- {"type": "result", "status": <int>, "error": "<message>"?}

Command output goes to this process's stdout and stderr; the protocol uses fd 3
only. Descriptor 4 carries nothing: it closes when the harness is gone, and the
runner then kills its process group, so no command outlives the session that
started it. The abstract syntax tree that was reported is the one compiled and
executed: the text is never parsed a second time. xonsh's parse depends on the
names in scope, so the parse context is fixed to exactly the globals the tree
runs with. This runner is a policy aid, not a sandbox: Python code can do
anything the surrounding Seatbelt profile allows.
"""

import ast
import builtins
import json
import os
import signal
import subprocess
import sys
import threading

PROTOCOL_FD = 3
PARENT_FD = 4
MAX_COMMAND_BYTES = 64 * 1024
MAX_SNIPPET = 200
GLOB_CHARS = frozenset("*?[")


def emit(message):
    os.write(PROTOCOL_FD, (json.dumps(message) + "\n").encode("utf-8"))


def read_message():
    line = sys.stdin.buffer.readline(MAX_COMMAND_BYTES + 1024)
    if not line.endswith(b"\n"):
        raise ValueError("protocol line missing or too long")
    value = json.loads(line)
    if not isinstance(value, dict):
        raise ValueError("protocol message must be an object")
    return value


def die_with_parent():
    """Kill this process group once the harness that started it is gone."""
    os.set_inheritable(PARENT_FD, False)

    def watch():
        try:
            while os.read(PARENT_FD, 1):
                pass
        except OSError:
            pass
        os.killpg(os.getpgrp(), signal.SIGKILL)

    threading.Thread(target=watch, daemon=True).start()


def snippet(node):
    return ast.unparse(node)[:MAX_SNIPPET]


def is_xonsh_call(node, name=None, prefix=None):
    return (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and isinstance(node.func.value, ast.Name)
        and node.func.value.id == "__xonsh__"
        and (name is None or node.func.attr == name)
        and (prefix is None or node.func.attr.startswith(prefix))
    )


def literal_value(node):
    """A plain string argument, or None when expansion makes it dynamic."""
    if is_xonsh_call(node, name="expand_path") and len(node.args) == 1 and not node.keywords:
        node = node.args[0]
    if not (isinstance(node, ast.Constant) and isinstance(node.value, str)):
        return None
    value = node.value
    # Tilde, environment, and glob expansion happen at run time.
    if value.startswith("~") or "$" in value or GLOB_CHARS & set(value):
        return None
    return value


def contains_subprocess(node):
    return any(is_xonsh_call(child, prefix="subproc_") for child in ast.walk(node))


def flatten_argv(node):
    """Argument nodes of one command; None when the shape is not recognized."""
    if isinstance(node, ast.List):
        return list(node.elts)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        left, right = flatten_argv(node.left), flatten_argv(node.right)
        return None if left is None or right is None else left + right
    if isinstance(node, ast.Call):
        return [node]  # a dynamic list such as @(python_value)
    return None


def analyze_subprocess(call, features):
    commands = []
    for keyword in call.keywords:
        if keyword.arg != "in_boolop":
            features.add("unrecognized")
    for arg in call.args:
        if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
            if arg.value == "|":
                features.add("pipe")
            elif arg.value == "&":
                features.add("background")
            else:
                features.add("unrecognized")
            continue
        nodes = flatten_argv(arg)
        if nodes is None:
            features.add("unrecognized")
            continue
        argv = []
        for node in nodes:
            if isinstance(node, ast.Tuple):
                features.add("redirect")
                argv.append({"redirect": snippet(node)})
                continue
            value = literal_value(node)
            if value is not None:
                argv.append({"literal": value})
                continue
            features.add("nested-command" if contains_subprocess(node) else "dynamic-argument")
            argv.append({"dynamic": snippet(node)})
        commands.append({"argv": argv})
    return commands


def analyze_statement(stmt):
    if isinstance(stmt, ast.Expr):
        value = stmt.value
        if is_xonsh_call(value, name="subproc_check_boolop") and len(value.args) == 1 and not value.keywords:
            value = value.args[0]
        operators, calls = [], None
        if isinstance(value, ast.BoolOp):
            operators = ["and" if isinstance(value.op, ast.And) else "or"] * (len(value.values) - 1)
            if all(is_xonsh_call(item, prefix="subproc_") for item in value.values):
                calls = value.values
        elif is_xonsh_call(value, prefix="subproc_"):
            calls = [value]
        if calls is not None:
            features = set()
            commands = []
            for call in calls:
                commands.extend(analyze_subprocess(call, features))
            return {
                "kind": "commands",
                "operators": operators,
                "commands": commands,
                "features": sorted(features),
            }
    return {"kind": "python", "node": type(stmt).__name__, "source": snippet(stmt)}


def main():
    from xonsh import __version__ as xonsh_version
    from xonsh.built_ins import XSH
    from xonsh.execer import Execer

    # No Shell object: it would start an interactive line editor on a pipe.
    # No import hooks: .xsh modules on sys.path must not become loadable code.
    # Non-interactive: job control would hand a terminal to child processes.
    XSH.load(ctx={}, execer=Execer(filename="<aidi-xonsh>"))
    XSH.env.update({"XONSH_INTERACTIVE": False, "XONSH_SUBPROC_CMD_RAISE_ERROR": True})

    request = read_message()
    command = request.get("command")
    if not isinstance(command, str) or not command.strip() or len(command.encode("utf-8")) > MAX_COMMAND_BYTES:
        emit({"type": "analysis", "ok": False, "error": "command must be a non-empty string under 64 KiB"})
        return 2

    run_globals = {"__builtins__": builtins, "__name__": "__aidi_xonsh__"}
    context = set(run_globals) | set(dir(builtins))
    try:
        tree = XSH.execer.parse(command + "\n", ctx=context)
    except SyntaxError as error:
        emit({"type": "analysis", "ok": False, "error": f"does not parse as xonsh: {error.msg}"})
        return 2
    if tree is None or not getattr(tree, "body", None):
        emit({"type": "analysis", "ok": False, "error": "command parsed to nothing"})
        return 2

    emit({
        "type": "analysis",
        "ok": True,
        "xonsh": xonsh_version,
        "statements": [analyze_statement(stmt) for stmt in tree.body],
    })

    decision = read_message()
    if decision.get("run") is not True:
        emit({"type": "result", "status": 125, "error": "not approved"})
        return 125

    die_with_parent()
    # Commands must never read the protocol channel.
    null = os.open(os.devnull, os.O_RDONLY)
    os.dup2(null, 0)
    status, error = 0, None
    try:
        exec(compile(tree, "<aidi-xonsh>", "exec"), run_globals)
    except subprocess.CalledProcessError as failure:
        status, error = failure.returncode or 1, f"command exited with status {failure.returncode}"
    except SystemExit as exit_request:
        status = exit_request.code if isinstance(exit_request.code, int) else 1
    except BaseException as failure:  # report every failure; never hide it
        status, error = 1, f"{type(failure).__name__}: {failure}"[:MAX_SNIPPET]
    sys.stdout.flush()
    sys.stderr.flush()
    result = {"type": "result", "status": status}
    if error:
        result["error"] = error
        print(f"aidi-xonsh: {error}", file=sys.stderr)
    emit(result)
    return status


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as failure:  # protocol or setup failure: fail visibly
        try:
            emit({"type": "analysis", "ok": False, "error": f"runner failure: {type(failure).__name__}: {failure}"[:MAX_SNIPPET]})
        except OSError:
            pass
        sys.exit(2)
