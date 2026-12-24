# Workflows

## Sign up and join a trip

```mermaid
sequenceDiagram
  actor O as Owner
  actor F as Friend
  participant A as API
  O->>A: Invite by email, or create a link
  A-->>O: Link, shown once (only its hash is stored)
  O->>F: Sends the link
  F->>A: Registers and confirms the email address
  F->>A: Accepts
  Note over A: An email invitation works only for that address.<br/>An open link can grant Editor or Viewer, never Admin.
  A-->>O: Notification: new traveler
```

## Record an expense

```mermaid
flowchart TD
  A[Amount, currency, category, payer] --> B{Same as the budget currency?}
  B -- yes --> R1[Rate 1]
  B -- no --> C{Trip rate locked?}
  C -- yes --> R2[Trip rate, no other allowed]
  C -- no --> D{Rate entered?}
  D -- yes --> R3[Entered rate]
  D -- no --> E{Trip rate set?}
  E -- yes --> R2b[Trip rate]
  E -- no --> R4[Rate stored for that date, else market rate]
  R1 & R2 & R3 & R2b & R4 --> S[Server converts and splits]
  S --> W{Cash from a wallet?}
  W -- yes --> X[Wallet balance falls, refused if too low]
  W -- no --> Y
  X --> Y[Saved in one transaction with audit entry]
  Y --> Z[Participants notified, budget alerts at 80% and 100%]
```

**Splitting.** Equally, by amount or by percent. ¥10,000 for three is ¥3,334, ¥3,333 and ¥3,333.

**Correcting.** *Edit* recalculates shares, cash and budgets. *Delete* is for mistakes. *Void* keeps the entry with a reason. *Refund* gives everyone back their part at the original rate, in part or in full.

## Settle up

1. Balance = paid for others − own share + repayments made − repayments received.
2. The app suggests the fewest payments that clear all balances (exact for up to 12 people with open balances, a close approximation above).
3. The payer records a repayment; it stays *pending* until the receiver or an admin confirms. When the receiver or an admin records it, it counts at once.
4. A repayment above what is owed is refused.

## Roles

| | Viewer | Editor | Admin | Owner |
| --- | :-: | :-: | :-: | :-: |
| See shared expenses, reports, balances | ✓ | ✓ | ✓ | ✓ |
| Add expenses, wallets, shopping, own budget | | ✓ | ✓ | ✓ |
| Change expenses added or paid by oneself | | ✓ | ✓ | ✓ |
| Change other people's shared expenses | | | ✓ | ✓ |
| Budgets, trip rate, categories, trip details | | | ✓ | ✓ |
| Invite and remove travelers | | | ✓ | ✓ |
| Appoint admins, transfer or delete the trip | | | | ✓ |

Nobody can leave or be removed while they still owe or are owed money. An archived trip is read-only until its status changes.
