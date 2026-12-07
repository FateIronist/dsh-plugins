/** Client ↔ Server 的四类主题名。clientId 复用一个 session 的 id；serverId 由 Server 实现方配置。 */
export interface TouchpointTopics {
  request: string
  notify: string
}

export function clientTopics(clientId: string): TouchpointTopics {
  return {
    request: `touchpoint.client.${clientId}.request`,
    notify: `touchpoint.client.${clientId}.notify`,
  }
}

export function serverTopics(serverId: string): TouchpointTopics {
  return {
    request: `touchpoint.server.${serverId}.request`,
    notify: `touchpoint.server.${serverId}.notify`,
  }
}
