# ER diagram

Generated from the migrated database. Two kinds of lines are left out to keep it readable: links to `currencies` (every currency column has one) and to `profiles` for who created, confirmed or cancelled a row.

References between tables of one trip are composite: `(trip_id, id)`. The database itself refuses to link an expense to a member, wallet or refund of another trip.

```mermaid
erDiagram
  cash_wallets ||--o{ cash_transactions : "wallet_id"
  cash_wallets ||--o{ expenses : "wallet_id"
  expense_categories ||--o{ expenses : "category_id"
  expense_categories ||--o{ trip_budgets : "category_id"
  expenses ||--o{ cash_transactions : "expense_id"
  expenses ||--o{ expense_attachments : "expense_id"
  expenses ||--o{ expense_splits : "expense_id"
  expenses ||--o{ expenses : "refund_of_id"
  expenses ||--o{ shopping_items : "expense_id"
  expenses ||--o{ transport_expenses : "expense_id"
  payment_methods ||--o{ expenses : "payment_method_id"
  payment_methods ||--o{ settlements : "payment_method_id"
  profiles ||--o{ notifications : "user_id"
  profiles ||--o{ trip_members : "user_id"
  trip_members ||--o{ cash_wallets : "owner_member_id"
  trip_members ||--o{ expense_splits : "member_id"
  trip_members ||--o{ expenses : "paid_by"
  trip_members ||--o{ settlements : "to_member_id"
  trip_members ||--o{ settlements : "from_member_id"
  trip_members ||--o{ shopping_items : "member_id"
  trip_members ||--o{ trip_budgets : "member_id"
  trips ||--o{ audit_logs : "trip_id"
  trips ||--o{ cash_wallets : "trip_id"
  trips ||--o{ exchange_rates : "trip_id"
  trips ||--o{ expense_categories : "trip_id"
  trips ||--o{ expenses : "trip_id"
  trips ||--o{ notifications : "trip_id"
  trips ||--o{ payment_methods : "trip_id"
  trips ||--o{ settlements : "trip_id"
  trips ||--o{ shopping_items : "trip_id"
  trips ||--o{ trip_budgets : "trip_id"
  trips ||--o{ trip_invitations : "trip_id"
  trips ||--o{ trip_members : "trip_id"
  audit_logs {
    uuid id PK
    uuid trip_id FK
    uuid actor_id
    text action
    text entity_type
    uuid entity_id
    jsonb old_data
    jsonb new_data
    uuid private_to
  }
  cash_transactions {
    uuid id PK
    uuid trip_id FK
    uuid wallet_id FK
    cash_tx_type type
    numeric amount
    uuid expense_id FK
    uuid exchange_group_id
    character counter_currency FK
    numeric counter_amount
    numeric exchange_rate
    date transaction_date
    text notes
    uuid client_request_id
  }
  cash_wallets {
    uuid id PK
    uuid trip_id FK
    uuid owner_member_id FK
    text name
    character currency FK
    boolean is_shared
  }
  currencies {
    character code PK
    text name
    text symbol
    smallint minor_units
  }
  exchange_rates {
    uuid id PK
    uuid trip_id FK
    character from_currency FK
    character to_currency FK
    numeric rate
    date rate_date
    rate_source source
  }
  expense_attachments {
    uuid id PK
    uuid trip_id FK
    uuid expense_id FK
    text storage_path
    text file_name
    text mime_type
    integer size_bytes
    uuid uploaded_by FK
  }
  expense_categories {
    uuid id PK
    uuid trip_id FK
    text code
    text name
    text icon
    integer sort_order
  }
  expense_splits {
    uuid id PK
    uuid trip_id FK
    uuid expense_id FK
    uuid member_id FK
    numeric percentage
    numeric amount
    numeric base_amount
  }
  expenses {
    uuid id PK
    uuid trip_id FK
    expense_kind kind
    uuid refund_of_id FK
    text name
    uuid category_id FK
    date expense_date
    numeric amount
    character currency FK
    numeric exchange_rate
    rate_source rate_source
    numeric base_amount
    numeric local_amount
    uuid paid_by FK
    uuid payment_method_id FK
    uuid wallet_id FK
    expense_type type
    split_method split_method
    text notes
    expense_status status
    text void_reason
    timestamp_with_time_zone voided_at
    uuid voided_by FK
    integer version
    uuid client_request_id
  }
  notifications {
    uuid id PK
    uuid user_id FK
    uuid trip_id FK
    text type
    text title
    text body
    text link
    timestamp_with_time_zone read_at
  }
  payment_methods {
    uuid id PK
    uuid trip_id FK
    payment_type type
    text name
    integer sort_order
  }
  profiles {
    uuid id PK
    text email
    text display_name
    character preferred_currency FK
  }
  settlements {
    uuid id PK
    uuid trip_id FK
    uuid from_member_id FK
    uuid to_member_id FK
    numeric amount
    character currency FK
    numeric exchange_rate
    numeric base_amount
    uuid payment_method_id FK
    date settled_on
    settlement_status status
    text notes
    uuid client_request_id
    uuid confirmed_by FK
    timestamp_with_time_zone confirmed_at
    uuid cancelled_by FK
    timestamp_with_time_zone cancelled_at
  }
  shopping_items {
    uuid id PK
    uuid trip_id FK
    uuid member_id FK
    text product_name
    text store
    integer quantity
    numeric unit_price
    discount_type discount_type
    numeric discount_value
    numeric tax_rate
    boolean price_includes_tax
    boolean tax_free
    numeric product_total
    numeric discount_total
    numeric tax_amount
    numeric final_price
    character currency FK
    numeric exchange_rate
    numeric base_amount
    shopping_status status
    uuid expense_id FK
  }
  transport_expenses {
    uuid id PK
    uuid trip_id FK
    uuid expense_id FK
    transport_mode mode
    text provider
    text origin
    text destination
  }
  trip_budgets {
    uuid id PK
    uuid trip_id FK
    budget_scope scope
    uuid category_id FK
    uuid member_id FK
    numeric amount
    text notes
  }
  trip_invitations {
    uuid id PK
    uuid trip_id FK
    text email
    member_role role
    text token_hash
    invitation_status status
    integer max_uses
    integer use_count
    timestamp_with_time_zone expires_at
    uuid invited_by FK
    timestamp_with_time_zone responded_at
  }
  trip_members {
    uuid id PK
    uuid trip_id FK
    uuid user_id FK
    member_role role
    member_status status
    timestamp_with_time_zone joined_at
    timestamp_with_time_zone removed_at
  }
  trips {
    uuid id PK
    text name
    text destination
    text country
    date start_date
    date end_date
    integer days
    integer nights
    character base_currency FK
    character local_currency FK
    numeric total_budget
    numeric exchange_rate
    boolean rate_locked
    timestamp_with_time_zone rate_locked_at
    text description
    text cover_path
    trip_status status
  }
```
