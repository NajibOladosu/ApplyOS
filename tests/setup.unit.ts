import '@testing-library/jest-dom'
import { vi, afterEach } from 'vitest'

vi.mock('server-only', () => ({}))

vi.stubGlobal(
  'IntersectionObserver',
  // Called with `new`, which arrow functions do not support.
  vi.fn(function () {
    return { observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() }
  })
)

// Files that opt into the node environment have no window.
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

afterEach(() => {
  vi.clearAllMocks()
})
