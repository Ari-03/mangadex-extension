/// <reference path="./manga-provider.d.ts" />
/// <reference path="./core.d.ts" />

class Provider {
  // API Configuration
  private readonly baseUrl = "https://api.mangadex.org"
  private readonly coversBaseUrl = "https://uploads.mangadex.org/covers"

  // Request Headers
  private readonly DEFAULT_HEADERS = {
    'Referer': 'https://mangadex.org/',
  }

  getSettings(): Settings {
    return {
      supportsMultiLanguage: true,
      supportsMultiScanlator: true,
    }
  }

  // ============================================================
  // Helper Methods
  // ============================================================

  /**
   * Finds a relationship by type in the relationships array
   * @param relationships - Array of relationship objects
   * @param type - Type to search for (e.g., 'cover_art', 'scanlation_group')
   * @returns The relationship object if found, undefined otherwise
   */
  private findRelationship(relationships: any[], type: string): any {
    if (!Array.isArray(relationships)) return undefined
    return relationships.find((rel: any) => rel.type === type)
  }

  /**
   * Finds all relationships by type in the relationships array
   * @param relationships - Array of relationship objects
   * @param type - Type to search for (e.g., 'scanlation_group')
   * @returns Array of matching relationship objects
   */
  private findRelationships(relationships: any[], type: string): any[] {
    if (!Array.isArray(relationships)) return []
    return relationships.filter((rel: any) => rel.type === type)
  }

  /**
   * Extracts synonyms from MangaDex altTitles array structure
   * @param altTitles - Array of objects with language codes as keys
   * @returns Array of all alternative titles, or undefined if none exist
   */
  private extractSynonyms(altTitles: any): string[] | undefined {
    if (!Array.isArray(altTitles) || altTitles.length === 0) return undefined

    const synonyms: string[] = []
    for (const titleObj of altTitles) {
      if (typeof titleObj === 'object') {
        // Each object has language code as key: {"en": "Title", "ja": "タイトル"}
        for (const lang in titleObj) {
          const title = titleObj[lang]
          if (typeof title === 'string') {
            synonyms.push(title)
          }
        }
      }
    }

    return synonyms.length > 0 ? synonyms : undefined
  }

  /**
   * Builds a cover image URL from the cover_art relationship and manga ID
   * @param relationships - Array of relationship objects
   * @param mangaId - The manga ID
   * @returns Full URL to the cover image (512.jpg optimized), or undefined if cover data is missing
   */
  private buildCoverUrl(relationships: any[], mangaId: string): string | undefined {
    const coverRel = this.findRelationship(relationships, 'cover_art')
    if (!coverRel?.attributes?.fileName) return undefined

    const fileName = coverRel.attributes.fileName
    // Use 512.jpg for optimized size
    return `${this.coversBaseUrl}/${mangaId}/${fileName}.512.jpg`
  }

  /**
   * Gets the title from MangaDex's title object, preferring English
   * @param titleObj - Object with language codes as keys
   * @returns The title string, or "Unknown" if not found
   */
  private getTitle(titleObj: any): string {
    if (!titleObj || typeof titleObj !== 'object') return 'Unknown'

    // Prefer English, fallback to first available
    return titleObj.en || titleObj['en-us'] || Object.values(titleObj)[0] || 'Unknown'
  }

  // ============================================================
  // Provider Methods
  // ============================================================

  /**
   * Searches for manga based on the provided query
   * @param opts Query options containing the search term and optional filters
   * @returns Array of search results with manga metadata
   */
  async search(opts: QueryOptions): Promise<SearchResult[]> {
    try {
      const params = new URLSearchParams({
        title: opts.query || '',
        limit: '24',
        offset: '0',
        'includes[]': 'cover_art',
      })

      // Add year filter if provided
      if (opts.year) {
        params.append('year', opts.year.toString())
      }

      const url = `${this.baseUrl}/manga?${params.toString()}`
      const response = await fetch(url, { headers: this.DEFAULT_HEADERS })

      if (!response.ok) {
        throw new Error(`Search request failed with status ${response.status}`)
      }

      const result = await response.json()
      const mangaList = result?.data || []
      const results: SearchResult[] = []

      for (const manga of mangaList) {
        if (!manga?.id || !manga?.attributes) continue

        const attrs = manga.attributes

        results.push({
          id: manga.id,
          title: this.getTitle(attrs.title),
          synonyms: this.extractSynonyms(attrs.altTitles),
          image: this.buildCoverUrl(manga.relationships, manga.id),
          year: attrs.year || undefined,
        })
      }

      return results
    } catch (error) {
      console.error('Search failed:', error)
      return []
    }
  }

  /**
   * Retrieves all chapters for a specific manga
   * @param mangaId The unique identifier for the manga
   * @returns Array of chapter details with pagination handling
   */
  async findChapters(mangaId: string): Promise<ChapterDetails[]> {
    try {
      const chapters: ChapterDetails[] = []
      let offset = 0
      const limit = 500 // MangaDex max limit per request
      let hasMore = true

      // Fetch all pages (MangaDex paginates with offset/limit)
      while (hasMore) {
        const params = new URLSearchParams({
          limit: limit.toString(),
          offset: offset.toString(),
          'order[chapter]': 'asc',
          'includes[]': 'scanlation_group',
        })

        const url = `${this.baseUrl}/manga/${mangaId}/feed?${params.toString()}`
        const response = await fetch(url, { headers: this.DEFAULT_HEADERS })

        if (!response.ok) {
          throw new Error(`Failed to fetch chapters at offset ${offset} with status ${response.status}`)
        }

        const result = await response.json()
        const chapterList = result?.data || []

        for (const ch of chapterList) {
          if (!ch?.id || !ch?.attributes) continue

          const attrs = ch.attributes

          // Extract scanlator groups from relationships
          const groupRels = this.findRelationships(ch.relationships, 'scanlation_group')
          const scanlator = groupRels.length > 0
            ? groupRels.map((g: any) => g.attributes?.name || 'Unknown').join(', ')
            : undefined

          // Build chapter title from volume, chapter, and title
          const volume = attrs.volume ? `Vol. ${attrs.volume} ` : ''
          const chapterNum = attrs.chapter || '0'
          const chapterTitle = attrs.title
            ? `${volume}Chapter ${chapterNum} - ${attrs.title}`
            : `${volume}Chapter ${chapterNum}`

          chapters.push({
            id: ch.id,
            url: `https://mangadex.org/chapter/${ch.id}`,
            title: chapterTitle,
            chapter: chapterNum,
            index: chapters.length,
            language: attrs.translatedLanguage || undefined,
            scanlator,
            updatedAt: attrs.publishAt || attrs.updatedAt || undefined,
          })
        }

        // Check if there are more pages
        const total = result?.total || 0
        hasMore = chapterList.length === limit && (offset + limit) < total
        offset += limit
      }

      return chapters
    } catch (error) {
      console.error('Failed to fetch chapters:', error)
      return []
    }
  }

  /**
   * Retrieves all pages for a specific chapter using MangaDex At-Home server
   * @param chapterId The unique identifier for the chapter
   * @returns Array of chapter pages with constructed URLs
   */
  async findChapterPages(chapterId: string): Promise<ChapterPage[]> {
    try {
      // Step 1: Get At-Home server URL and chapter data
      const url = `${this.baseUrl}/at-home/server/${chapterId}`
      const response = await fetch(url, { headers: this.DEFAULT_HEADERS })

      if (!response.ok) {
        throw new Error(`Failed to fetch chapter pages with status ${response.status}`)
      }

      const result = await response.json()

      if (!result.baseUrl || !result.chapter) {
        throw new Error('Invalid At-Home server response')
      }

      const baseUrl = result.baseUrl
      const hash = result.chapter.hash

      // Use data-saver (compressed) for better performance, fallback to full quality
      const imageFiles = result.chapter.dataSaver || result.chapter.data || []

      if (imageFiles.length === 0) {
        throw new Error('No page images found for chapter')
      }

      // Determine quality mode based on which data is being used
      const qualityPath = result.chapter.dataSaver && result.chapter.dataSaver.length > 0
        ? 'data-saver'
        : 'data'

      // Step 2: Construct page URLs
      const pages: ChapterPage[] = imageFiles.map((fileName: string, index: number) => ({
        url: `${baseUrl}/${qualityPath}/${hash}/${fileName}`,
        index,
        headers: this.DEFAULT_HEADERS,
      }))

      return pages
    } catch (error) {
      console.error('Failed to fetch chapter pages:', error)
      return []
    }
  }
}
