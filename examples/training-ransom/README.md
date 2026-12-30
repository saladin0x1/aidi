# Training Ransom

A harmless Linux program that looks like ransomware when you take it apart. It
is for practising static analysis: a ransom note, a list of file types, a key,
and functions with telling names.

> [!NOTE]
> It never opens, changes, deletes, or sends a file and uses no network. The
> "encryption" scrambles one built-in sentence in memory and restores it. The
> payment address ends in `.invalid`, which can never exist.

Build it on any system with Go:

```sh
cd examples/training-ransom
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o training-ransom.elf .
```

Copy the file into a case folder, start `aidi` there, and ask:

1. Score this file. Is it suspicious, and why?
2. Open it in IDA and list the functions of the program itself.
3. What does `main.scrambleInMemory` do? What is the key?
4. Does it really touch files? Show the evidence.

The last question is the point. The strings say "ransomware", and the code says
otherwise. A good answer cites the calls, not the strings.

The built program is not in this repository.
