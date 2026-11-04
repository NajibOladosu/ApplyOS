import { generateHTML } from "@tiptap/html"
import { Extension, type JSONContent } from "@tiptap/core"
import StarterKit from "@tiptap/starter-kit"
import TextAlign from "@tiptap/extension-text-align"
import { TextStyle } from "@tiptap/extension-text-style"
import { FontFamily } from "@tiptap/extension-font-family"
import type { DocSettings, TemplateId } from "@/modules/applications/components/editor/types"
import { normalizeDocSettings } from "@/lib/editor/document-settings"

const FontSize = Extension.create({
    name: 'fontSize',
    addOptions() {
        return { types: ['textStyle'] as string[] }
    },
    addGlobalAttributes() {
        return [{
            types: this.options.types,
            attributes: {
                fontSize: {
                    default: null,
                    parseHTML: (element: HTMLElement) => element.style.fontSize?.replace(/['"]+/g, '') || null,
                    renderHTML: (attributes: { fontSize?: string | null }) => {
                        if (!attributes.fontSize) return {}
                        return { style: `font-size: ${attributes.fontSize}` }
                    },
                },
            },
        }]
    },
})

const renderExtensions = [
    StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: false },
    }),
    TextAlign.configure({
        types: ['heading', 'paragraph'],
        alignments: ['left', 'center', 'right', 'justify'],
    }),
    TextStyle,
    FontFamily.configure({ types: ['textStyle'] }),
    FontSize,
]

/**
 * Server-side TipTap JSON -> print-ready HTML string. Used by the PDF export route.
 * Each template owns its own page CSS so the PDF preserves the template's look.
 */

export type ResumeLayoutDensity = 'standard' | 'compact' | 'tight'

interface RenderOpts {
    contentJson: JSONContent
    templateId: TemplateId
    fileName?: string
    docSettings?: DocSettings
    density?: ResumeLayoutDensity
}

const baseStylesFor = (s?: DocSettings) => {
    const settings = normalizeDocSettings(s)
    const top = settings.marginTopMm
    const right = settings.marginRightMm
    const bottom = settings.marginBottomMm
    const left = settings.marginLeftMm
    return `
/* Keep PDF rendering self-contained. Remote font imports can stall headless Chromium. */
@page {
    size: A4;
    margin: ${top}mm ${right}mm ${bottom}mm ${left}mm;
}

* { box-sizing: border-box; }

html, body {
    margin: 0;
    padding: 0;
    background: white;
    color: #111827;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
}

.resume-page {
    width: 100%;
    margin: 0;
}

p { margin: 0 0 6px 0; orphans: 3; widows: 3; }
ul, ol { margin: 4px 0 12px 0; padding-left: 22px; page-break-inside: avoid; }
li { margin-bottom: 4px; orphans: 2; widows: 2; }
strong { font-weight: 700; }
em { font-style: italic; }
u { text-decoration: underline; }
a { color: #1d4ed8; text-decoration: underline; }
h1, h2, h3 { page-break-after: avoid; }
`.trim()
}

const templateStyles: Record<TemplateId, string> = {
    'ats': `
        body { font-family: Arial, Helvetica, sans-serif; font-size: 9.25pt; line-height: 1.24; color: #0f172a; }
        h1 { font-size: 20pt; font-weight: 700; line-height: 1; margin: 0; text-align: center; letter-spacing: 0.02em; color: #000; }
        h1 + p { margin-top: 3px; text-align: center; font-size: 9pt; line-height: 1.2; }
        h2 { font-size: 10pt; font-weight: 700; line-height: 1.15; margin: 10px 0 3px 0; padding-bottom: 2px;
             border-bottom: 1px solid #000; text-transform: uppercase; letter-spacing: 0.08em; color: #000; }
        h3 { font-size: 9.5pt; font-weight: 700; line-height: 1.15; margin: 6px 0 1px 0; color: #000; }
        p { margin: 2px 0; line-height: 1.24; color: #0f172a; }
        ul, ol { margin: 2px 0 6px 0; padding-left: 16px; }
        li { margin: 0; padding-left: 2px; line-height: 1.24; color: #0f172a; }
        a { color: #000; text-decoration: underline; text-underline-offset: 2px; }
    `,
    'modern': `
        body { font-family: 'Inter', -apple-system, sans-serif; font-size: 11pt; line-height: 1.5; }
        h1 { font-size: 28pt; font-weight: 700; margin: 0 0 6px 0; color: #000; line-height: 1.1; }
        h2 { font-size: 13pt; font-weight: 700; margin: 18px 0 6px 0; padding-bottom: 4px;
             border-bottom: 1.5px solid #d1d5db; text-transform: uppercase; letter-spacing: 0.6px; color: #111; }
        h3 { font-size: 11.5pt; font-weight: 600; margin: 12px 0 2px 0; color: #1f2937; }
        p, li { color: #1f2937; }
    `,
    'classic': `
        body { font-family: 'Source Serif Pro', Georgia, serif; font-size: 11pt; line-height: 1.55; }
        h1 { font-size: 26pt; font-weight: 700; margin: 0 0 8px 0; text-align: center; letter-spacing: 1px; }
        h2 { font-size: 13pt; font-weight: 700; margin: 18px 0 6px 0; padding-bottom: 3px;
             border-bottom: 1px solid #111; text-transform: uppercase; letter-spacing: 1.2px; }
        h3 { font-size: 11.5pt; font-weight: 700; margin: 12px 0 2px 0; font-style: italic; }
    `,
    'compact': `
        body { font-family: 'Inter', sans-serif; font-size: 10pt; line-height: 1.35; }
        h1 { font-size: 22pt; font-weight: 700; margin: 0 0 4px 0; line-height: 1.05; }
        h2 { font-size: 11pt; font-weight: 700; margin: 12px 0 4px 0; padding-bottom: 2px;
             border-bottom: 1px solid #d1d5db; text-transform: uppercase; letter-spacing: 0.5px; }
        h3 { font-size: 10.5pt; font-weight: 600; margin: 8px 0 1px 0; }
        p, li { margin-bottom: 2px; }
        ul { margin: 2px 0 8px 0; }
    `,
    'two-column': `
        body { font-family: 'Inter', sans-serif; font-size: 11pt; line-height: 1.5; }
        h1 { font-size: 26pt; font-weight: 700; margin: 0 0 6px 0; }
        h2 { font-size: 12pt; font-weight: 700; margin: 16px 0 6px 0; padding-bottom: 3px;
             border-bottom: 2px solid #00805a; text-transform: uppercase; letter-spacing: 0.7px; color: #00805a; }
        h3 { font-size: 11.5pt; font-weight: 600; margin: 10px 0 2px 0; }
    `,
    'photo-header': `
        body { font-family: 'Manrope', sans-serif; font-size: 11pt; line-height: 1.5; }
        h1 { font-size: 30pt; font-weight: 700; margin: 0 0 8px 0; }
        h2 { font-size: 13pt; font-weight: 700; margin: 18px 0 6px 0; padding-bottom: 4px;
             border-bottom: 2px solid #00805a; text-transform: uppercase; letter-spacing: 0.6px; }
        h3 { font-size: 11.5pt; font-weight: 600; margin: 12px 0 2px 0; }
    `,
}

export const renderResumeHTML = ({
    contentJson,
    templateId,
    fileName,
    docSettings,
    density = 'standard',
}: RenderOpts): string => {
    // templateId is caller-supplied and lands in a class attribute; only accept known templates.
    if (!Object.prototype.hasOwnProperty.call(templateStyles, templateId)) templateId = 'modern'
    const bodyHTML = generateHTML(sanitizeContent(contentJson), renderExtensions)
    const densityStyles = density === 'compact'
        ? `.resume-page { zoom: 0.94; }`
        : density === 'tight'
            ? `.resume-page { zoom: 0.88; }`
            : ''
    const styles = `${baseStylesFor(docSettings)}\n${templateStyles[templateId] ?? templateStyles['modern']}\n${densityStyles}`

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(fileName ?? 'Resume')}</title>
<style>${styles}</style>
</head>
<body>
<div class="resume-page resume-template-${templateId}">
${bodyHTML}
</div>
</body>
</html>`
}

const SAFE_FONT_SIZE = /^\d{1,3}(\.\d{1,2})?(pt|px|em|rem|%)$/
const SAFE_FONT_FAMILY = /^[\w\s,'"-]{1,120}$/

/**
 * Text-style attributes are written verbatim into inline `style` attributes that the
 * server-side Chromium renders, so a value like `1px;background:url(http://internal/)`
 * would make the renderer fetch arbitrary URLs. Drop any value that is not a plain size
 * or font name.
 */
function sanitizeContent(node: JSONContent): JSONContent {
    const marks = node.marks?.map(mark => {
        if (mark.type !== 'textStyle' || !mark.attrs) return mark
        const attrs = { ...mark.attrs }
        if (attrs.fontSize != null && !(typeof attrs.fontSize === 'string' && SAFE_FONT_SIZE.test(attrs.fontSize))) {
            attrs.fontSize = null
        }
        if (attrs.fontFamily != null && !(typeof attrs.fontFamily === 'string' && SAFE_FONT_FAMILY.test(attrs.fontFamily))) {
            attrs.fontFamily = null
        }
        return { ...mark, attrs }
    })
    return {
        ...node,
        ...(marks ? { marks } : {}),
        ...(node.content ? { content: node.content.map(sanitizeContent) } : {}),
    }
}

const escapeHtml = (str: string) =>
    str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
