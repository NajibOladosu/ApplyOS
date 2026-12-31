import { describe, expect, it } from 'vitest'
import { isBlockedAddress, isPublicHttpUrl } from '@/lib/security/url-validator'
import { renderResumeHTML } from '@/lib/editor/render-html'
import { feedbackNotificationTemplate } from '@/shared/infrastructure/email/templates/feedback-notification'
import type { TemplateId } from '@/modules/applications/components/editor/types'

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1',
    '0.0.0.0', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe',
    '64:ff9b::7f00:1',
  ])('blocks %s', ip => {
    expect(isBlockedAddress(ip)).toBe(true)
  })

  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])('allows public %s', ip => {
    expect(isBlockedAddress(ip)).toBe(false)
  })
})

describe('isPublicHttpUrl', () => {
  it('rejects bracketed IPv4-mapped loopback literals', async () => {
    expect((await isPublicHttpUrl('http://[::ffff:127.0.0.1]/')).ok).toBe(false)
  })
  it('rejects URLs with embedded credentials', async () => {
    expect((await isPublicHttpUrl('http://user:pass@8.8.8.8/')).ok).toBe(false)
  })
})

describe('renderResumeHTML', () => {
  const doc = (marks: Array<{ type: string; attrs: Record<string, unknown> }>) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi', marks }] }],
  })

  it('ignores unknown template ids instead of injecting them into markup', () => {
    const html = renderResumeHTML({
      contentJson: doc([]),
      templateId: '"><script>alert(1)</script>' as TemplateId,
    })
    expect(html).not.toContain('<script>')
    expect(html).toContain('resume-template-modern')
  })

  it('drops CSS-injecting font attributes', () => {
    const html = renderResumeHTML({
      contentJson: doc([{
        type: 'textStyle',
        attrs: { fontSize: '1px;background:url(http://169.254.169.254/)', fontFamily: 'x;background:url(http://a)' },
      }]),
      templateId: 'modern',
    })
    expect(html).not.toContain('url(')
  })

  it('keeps valid font attributes', () => {
    const html = renderResumeHTML({
      contentJson: doc([{ type: 'textStyle', attrs: { fontSize: '12pt', fontFamily: 'Georgia, serif' } }]),
      templateId: 'modern',
    })
    expect(html).toContain('font-size: 12pt')
    expect(html).toContain('Georgia')
  })
})

describe('feedbackNotificationTemplate', () => {
  it('escapes user-supplied fields', () => {
    const html = feedbackNotificationTemplate({
      userEmail: 'a@b.c',
      userName: '<b>name</b>',
      feedbackType: 'bug',
      title: '<a href="https://evil.example">click</a>',
      description: '<img src=x>',
      submittedAt: new Date(0),
    }, 'https://applyos.io')
    expect(html).not.toContain('<a href="https://evil.example">')
    expect(html).not.toContain('<img src=x>')
    expect(html).toContain('&lt;b&gt;name&lt;/b&gt;')
  })
})
