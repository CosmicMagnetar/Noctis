export type Mode = 'all' | 'focus' | 'quiet'

declare module 'claude-code' {
  interface PluginState {
    tandem: { mode: Mode }
  }
}
