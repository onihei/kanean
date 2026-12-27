import { vi } from 'vitest'
import type { DesktopEnv } from '../desktopRoutes.js'

/** 何もしない、デスクトップ側の操作。試すものだけを渡す。 */
export const desktopEnv = (over: Partial<DesktopEnv> = {}): DesktopEnv => ({
  sourcePath: '',
  destinationDir: '',
  reveal: vi.fn(),
  chooseFolder: async () => null,
  showBackupFolder: vi.fn(),
  print: vi.fn(),
  printed: () => null,
  ...over,
})
