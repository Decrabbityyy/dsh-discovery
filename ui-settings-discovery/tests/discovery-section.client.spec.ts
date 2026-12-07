import { describe, expect, it } from 'vitest'
import { DiscoverySection } from '../src/client/DiscoverySection.tsx'

describe('discovery section', () => {
  it('renders null until the shell injects the section dependencies', () => {
    expect(DiscoverySection({})).toBeNull()
  })
})
