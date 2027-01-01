# ADR 0016: VM protection is at MVP level

- Status: Accepted
- Date: 2026-12-30

## Context

ADRs 0005 to 0008 and 0014 describe how VMs should be protected. Reading them,
one could believe that all of it exists. It does not. This record says what holds
today, so that nobody trusts a VM with more than it can take.

## Decision

1. **Aïdi's VMs are a minimum viable product.** They are for booting, watching,
   and deleting a clean system. **No malware runs in them** until the list under
   "Missing" is done or the user accepts each open item in a later ADR.
2. The work comes after the current milestone. This record is updated when an
   item is done.

### In place

- A VM has no network device, shared folder, clipboard, keyboard, or USB.
- It runs on a copy of its disk, starts once, and is deleted afterwards.
- The helper has one entitlement, for virtualization, and refuses requests it
  does not know. It stops its VMs when Aïdi goes away.
- Starting and stopping a VM asks the user. No tool runs a command in one or
  moves a file in or out. Only the user has a shell in it (ADR 0017).

### Missing

| What | Why it matters | Where it was decided |
| --- | --- | --- |
| **A sandbox around the helper** | `aidi-vmd` runs with all of the user's rights. A guest that breaks out of the virtual machine into the helper has them too | ADR 0006, decision 13 |
| Limits on the disk a guest may fill | A guest can grow its copy up to the size of its virtual disk | New |
| An isolated network for samples that need one | Today the only safe network is none | ADR 0007 |
| The rules for running a sample | Approval, delivery, time limit, and order of collection are written but not built | ADR 0008 |
| A tested escape attempt | The shell was attacked by a model three times. The VM never was | New |

The virtual machine itself is Apple's code and runs in a process of Apple's. This
project has not tested how well it withstands an attack.

## Consequences

- The README and the tools say that a VM is not for malware yet.
- The agent's `vm_start` tells the model the same.

## Alternatives considered

- **Leaving the status to the helper's README.** Rejected: a decision that reads
  as done is easily taken for done.
- **Removing the VM tools until they are protected.** Rejected: booting a clean
  system is safe enough and needed to build the rest.

## Security and forensic impact

None by itself. It prevents a false sense of safety.
