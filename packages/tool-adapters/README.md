# Tool Adapters

Safe wrappers for external forensic tools. An adapter owns capability detection, exact version capture, argument construction, execution limits, output parsing, and normalization into core records.

Adapters must not interpolate evidence-controlled values into shell command strings.
