# Security model

Aïdi is a local digital-forensics tool. Model output, evidence, repository content, filenames, archives, and external-tool output are untrusted.

The agent process is not a security sandbox. It has the permissions of the macOS user that starts it. Strong isolation requires a dedicated account, sandbox, or virtual machine.

Report suspected vulnerabilities privately to the project maintainer. Do not include real evidence, credentials, or sensitive case data in a report.
