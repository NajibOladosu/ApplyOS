import { MetadataRoute } from 'next'

export default function robots(): MetadataRoute.Robots {
    return {
        rules: {
            userAgent: '*',
            allow: '/',
            disallow: ['/api/', '/oauth/', '/dashboard/', '/applications/', '/documents/', '/interview/', '/feedback/', '/profile/', '/settings/', '/upload/'],
        },
        sitemap: 'https://www.applyos.io/sitemap.xml',
    }
}
