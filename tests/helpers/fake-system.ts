/** In-memory stand-in for wg(8), Xray and systemd. */
export class FakeSystem {
  peers = new Map<string, { ip: string; rx: number; tx: number }>();
  xrayConfig: unknown = null;
  xrayClients = new Set<string>();
  xrayTraffic = new Map<string, number>();
  restarts = 0;
  failNextWg = false;

  async wgSetPeer(publicKey: string, ip: string) {
    if (this.failNextWg) {
      this.failNextWg = false;
      throw new Error("wg failed");
    }
    const existing = this.peers.get(publicKey);
    this.peers.set(publicKey, existing ? { ...existing, ip } : { ip, rx: 0, tx: 0 });
  }
  async wgRemovePeer(publicKey: string) {
    this.peers.delete(publicKey);
  }
  async wgDump() {
    const lines = ["PRIV\tPUB\t51820\toff"];
    for (const [k, p] of this.peers) lines.push(`${k}\t(none)\t1.2.3.4:5555\t${p.ip}\t1700000000\t${p.rx}\t${p.tx}\t25`);
    return lines.join("\n");
  }
  async xrayWriteConfig(config: unknown) {
    const changed = JSON.stringify(config) !== JSON.stringify(this.xrayConfig);
    this.xrayConfig = config;
    return changed;
  }
  async xrayAddClient(client: { email: string }) {
    this.xrayClients.add(client.email);
  }
  async xrayRemoveClient(email: string) {
    this.xrayClients.delete(email);
  }
  async xrayRestart() {
    this.restarts++;
  }
  async xrayStats() {
    const stat = [...this.xrayTraffic].map(([email, value]) => ({ name: `user>>>${email}>>>traffic>>>downlink`, value: String(value) }));
    this.xrayTraffic.clear();
    return JSON.stringify({ stat });
  }
  async isActive() {
    return true;
  }
}

