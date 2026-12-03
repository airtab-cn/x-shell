declare module '@novnc/novnc' {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, channel: WebSocket | RTCDataChannel, options?: {
      shared?: boolean;
      credentials?: { username?: string; password?: string };
    });
    scaleViewport: boolean;
    background: string;
    focus(): void;
    disconnect(): void;
    approveServer(): void;
  }
}
