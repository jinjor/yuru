export class TopicTabs {
  private readonly orders = new Map<string, readonly string[]>();
  private readonly lastTerminalNumbers = new Map<string, number>();

  takeTerminalNumber(topicId: string): number {
    const number = (this.lastTerminalNumbers.get(topicId) ?? 0) + 1;
    this.lastTerminalNumbers.set(topicId, number);
    return number;
  }

  getOrder(topicId: string, tabIds: readonly string[]): string[] {
    const existing = new Set(tabIds);
    const known = (this.orders.get(topicId) ?? []).filter((tabId) => existing.has(tabId));
    return [...new Set([...known, ...tabIds])];
  }

  rememberOrder(topicId: string, tabIds: readonly string[]): void {
    this.orders.set(topicId, this.getOrder(topicId, tabIds));
  }

  reorder(topicId: string, tabOrder: readonly string[], tabIds: readonly string[]): boolean {
    const requested = new Set(tabOrder);
    if (tabOrder.length !== tabIds.length || !tabIds.every((tabId) => requested.has(tabId))) {
      return false;
    }
    this.orders.set(topicId, tabOrder);
    return true;
  }

  forget(topicId: string): void {
    this.orders.delete(topicId);
    this.lastTerminalNumbers.delete(topicId);
  }
}
