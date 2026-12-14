import { connectorUrl as relayConnectorUrl, RELAY_URL } from "../../../shared/relay.ts";
import { send } from "../messages.ts";
import { isValidIdentity } from "../agent/protocol.ts";
import { AGENT_KEYS, relayBases } from "../agent/state.ts";

/** Read the mirror. Only the background can create a link, including on first install. */
export async function currentLink(): Promise<string> {
  const got = await chrome.storage.local.get([AGENT_KEYS.identity, AGENT_KEYS.devRelayUrl]);
  const identity = got[AGENT_KEYS.identity];
  if (!isValidIdentity(identity)) return send<string>({ type: "connector-url" });
  return relayConnectorUrl(identity.id, identity.token, relayBases(got[AGENT_KEYS.devRelayUrl], RELAY_URL).http);
}
