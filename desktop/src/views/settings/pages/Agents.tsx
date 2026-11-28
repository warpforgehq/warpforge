import AccountsPanel from "@/components/AccountsPanel";
import AgentSetupPanel from "@/components/AgentSetupPanel";
import { useDaemonSelector } from "@/hooks/useDaemonSelector";

import { SettingsPage, SettingsSection } from "../primitives";
import { AgentDefaults } from "./AgentDefaults";

export default function AgentsPage() {
  const agents = useDaemonSelector((state) => state.snapshot.agents);

  return (
    <SettingsPage page="agents">
      <AgentDefaults agents={agents} />
      <SettingsSection id="agent-setup" title="Agents">
        <AgentSetupPanel modelLists />
      </SettingsSection>
      <SettingsSection id="accounts" title="Accounts & usage">
        <AccountsPanel />
      </SettingsSection>
    </SettingsPage>
  );
}
