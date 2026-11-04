import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/shared/db/supabase/server"
import { renderResumeHTML, type ResumeLayoutDensity } from "@/lib/editor/render-html"
import { rateLimitMiddleware, RATE_LIMITS } from "@/lib/middleware/rate-limit"
import type { DocSettings, TemplateId } from "@/modules/applications/components/editor/types"
import type { JSONContent } from "@tiptap/core"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

/**
 * Renders TipTap JSON into a print-ready HTML document, then drives a headless
 * Chromium via puppeteer-core (with @sparticuz/chromium for Vercel) to produce
 * a PDF. Returns the PDF buffer as application/pdf.
 *
 * Security: requires authenticated user. No external URLs fetched at print time.
 */

async function launchBrowser() {
    const isProduction = process.env.NODE_ENV === "production" || process.env.VERCEL === "1"
    const puppeteer = await import("puppeteer-core")

    if (isProduction) {
        const { default: chromium } = await import("@sparticuz/chromium")
        return puppeteer.launch({
            args: chromium.args,
            executablePath: await chromium.executablePath(),
            headless: true,
            defaultViewport: { width: 1240, height: 1754, deviceScaleFactor: 2 },
        })
    }

    const localExecutablePath =
        process.env.PUPPETEER_EXECUTABLE_PATH ||
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

    return puppeteer.launch({
        executablePath: localExecutablePath,
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
    })
}

export async function POST(req: NextRequest) {
    try {
        const supabase = await createClient()
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) {
            return new NextResponse("Unauthorized", { status: 401 })
        }

        const rateLimitResponse = await rateLimitMiddleware(req, RATE_LIMITS.general, async () => user.id)
        if (rateLimitResponse) return rateLimitResponse

        const body = await req.json()
        const { contentJson, templateId, fileName, docSettings, fitToOnePage } = body as {
            contentJson?: JSONContent
            templateId?: TemplateId
            fileName?: string
            docSettings?: DocSettings
            fitToOnePage?: boolean
        }

        if (!contentJson) {
            return new NextResponse("Missing contentJson", { status: 400 })
        }

        const selectedTemplate = templateId ?? "modern"
        const densities: ResumeLayoutDensity[] = fitToOnePage || selectedTemplate === "ats"
            ? ["standard", "compact", "tight"]
            : ["standard"]

        const browser = await launchBrowser()
        try {
            const { PDFDocument } = await import("pdf-lib")
            const page = await browser.newPage()
            // The document is self-contained: no scripts and no network access, so
            // user-controlled content can never make the renderer reach other hosts.
            await page.setJavaScriptEnabled(false)
            await page.setRequestInterception(true)
            page.on("request", request => {
                if (request.url().startsWith("data:")) request.continue()
                else request.abort()
            })
            await page.emulateMediaType("print")
            let pdf: Uint8Array | null = null
            let pageCount = 0
            let appliedDensity: ResumeLayoutDensity = "standard"

            for (const density of densities) {
                const html = renderResumeHTML({
                    contentJson,
                    templateId: selectedTemplate,
                    fileName,
                    docSettings,
                    density,
                })
                // The generated document is fully self-contained, so waiting for
                // network idleness only adds a failure mode when a host blocks
                // outbound requests. DOM readiness is sufficient for printing.
                await page.setContent(html, {
                    waitUntil: "domcontentloaded",
                    timeout: 10_000,
                })
                pdf = await page.pdf({
                    format: "A4",
                    printBackground: true,
                    // @page is the single source of truth for editor margins.
                    preferCSSPageSize: true,
                })
                pageCount = (await PDFDocument.load(pdf)).getPageCount()
                appliedDensity = density
                if (pageCount <= 1) break
            }

            if (!pdf) throw new Error("PDF renderer returned no output")

            const safeName = (typeof fileName === "string" ? fileName : "resume")
                .replace(/\.[^.]+$/, "")
                .replace(/[^\w .-]/g, "_")
                .slice(0, 100) || "resume"
            return new NextResponse(pdf as unknown as BodyInit, {
                status: 200,
                headers: {
                    "Content-Type": "application/pdf",
                    "Content-Disposition": `attachment; filename="${safeName}_edited.pdf"`,
                    "Cache-Control": "no-store",
                    "X-Resume-Page-Count": String(pageCount),
                    "X-Resume-Layout-Density": appliedDensity,
                    "X-Resume-Layout-Verified": String(pageCount <= 1),
                },
            })
        } finally {
            await browser.close()
        }
    } catch (error) {
        console.error("[PDF Export] Error:", error)
        return new NextResponse(
            JSON.stringify({ error: "PDF export failed" }),
            { status: 500, headers: { "Content-Type": "application/json" } },
        )
    }
}
