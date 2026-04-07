import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { randomUUID } from 'crypto';
import type { OrderLine } from '@/types/order';

export async function POST(req: NextRequest) {
  // Check API key before proceeding
  if (!process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY === 'din-nyckel-här') {
    return NextResponse.json(
      { error: 'ANTHROPIC_API_KEY saknas i .env.local. Ange din API-nyckel och starta om servern.' },
      { status: 500 }
    );
  }

  try {
    const formData = await req.formData();
    const file = formData.get('file') as File | null;

    if (!file || file.type !== 'application/pdf') {
      return NextResponse.json(
        { error: 'En PDF-fil krävs.' },
        { status: 400 }
      );
    }

    // Check file size (max ~32MB base64 ≈ 24MB file)
    if (file.size > 24 * 1024 * 1024) {
      return NextResponse.json(
        { error: 'PDF-filen är för stor. Max 24 MB.' },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const base64Data = Buffer.from(arrayBuffer).toString('base64');

    const client = new Anthropic();

    const response = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 4096,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'document',
              source: {
                type: 'base64',
                media_type: 'application/pdf',
                data: base64Data,
              },
            },
            {
              type: 'text',
              text: `Extrahera alla orderrader från detta inköpsorderdokument och returnera ENBART ett JSON-objekt med exakt denna struktur — ingen markdown, inga backticks, ingen förklaring utanför JSON:

{
  "customer": "kundnamn som sträng",
  "order_id": "ordernummer eller null",
  "order_date": "datum som sträng eller null",
  "lines": [
    {
      "quantity": nummer,
      "product_name": "produktnamn",
      "dimensions": "mått i format BREDDxHÖJD t.ex. 840x1900, eller tom sträng",
      "fabric": "tyg/material-namn inklusive färg",
      "article_number": "artikelnummer eller strängen ARTICLE_MISSING om det saknas"
    }
  ]
}

Regler:
- Använd exakt strängen "ARTICLE_MISSING" om artikelnummer saknas för en rad.
- Extrahera mått i millimeter om möjligt. Format: BREDDxHÖJD utan mellanslag.
- Inkludera ALLA rader i dokumentet, även om vissa fält saknas.
- Svara ENBART med JSON-objektet, inget annat.`,
            },
          ],
        },
      ],
    });

    const rawText = response.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as { type: 'text'; text: string }).text)
      .join('');

    if (!rawText.trim()) {
      return NextResponse.json(
        { error: 'Claude returnerade ett tomt svar. Försök med en annan PDF.' },
        { status: 422 }
      );
    }

    // Strip any markdown backticks if the model sends them
    const cleaned = rawText.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();

    let parsed;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      console.error('JSON-parsning misslyckades. Rått svar:', cleaned);
      return NextResponse.json(
        { error: 'Claude returnerade ogiltigt JSON-format. Försök igen.' },
        { status: 422 }
      );
    }

    // Add unique ids and default values to each line
    const lines = (parsed.lines ?? []).map(
      (line: Omit<OrderLine, 'id' | 'status' | 'notes'>) => ({
        ...line,
        id: randomUUID(),
        status: 'OK' as const,
        notes: '',
      })
    );

    return NextResponse.json({ ...parsed, lines });
  } catch (err: unknown) {
    console.error('Extraktionsfel:', err);

    // Specific Anthropic API errors
    if (err instanceof Anthropic.AuthenticationError) {
      return NextResponse.json(
        { error: 'Ogiltig API-nyckel. Kontrollera ANTHROPIC_API_KEY i .env.local.' },
        { status: 401 }
      );
    }
    if (err instanceof Anthropic.PermissionDeniedError) {
      return NextResponse.json(
        { error: 'API-nyckeln saknar behörighet. Kontrollera dina rättigheter på console.anthropic.com.' },
        { status: 403 }
      );
    }
    if (err instanceof Anthropic.NotFoundError) {
      return NextResponse.json(
        { error: 'Modellen claude-sonnet-4-6 hittades inte. Kontrollera att ditt konto har tillgång.' },
        { status: 404 }
      );
    }
    if (err instanceof Anthropic.RateLimitError) {
      return NextResponse.json(
        { error: 'Rate limit nådd. Vänta en stund och försök igen.' },
        { status: 429 }
      );
    }

    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `Extraktionsfel: ${message}` },
      { status: 422 }
    );
  }
}
