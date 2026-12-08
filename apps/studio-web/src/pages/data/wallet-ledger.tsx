import { WalletLedgerView } from "../../components/WalletLedgerView.tsx";

// Story 10.7: the wallet ledger under "System ledgers". It mounts the legacy WalletLedgerView until story 10.11
// replaces it.

export function WalletLedger() {
  return <WalletLedgerView />;
}
