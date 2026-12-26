export interface PaymentSmsStep {
  label: string;
  shortcode: string;
  format: string;
  example: string;
  copyText: string;
  reply: string;
  raw: string;
}

export interface ParsedPaymentMethod {
  feeDeadline: string;
  rawInstructions: string;
  lines: string[];
  intro: string;
  smsSteps: PaymentSmsStep[];
  detectedShortcode: string;
  detectedUserId: string;
  detectedMethod: string;
  hasPaymentInfo: boolean;
}

export const KNOWN_NOTE_PREFIXES = [
  'Drive Folder',
  'Applicant Copy (Unpaid)',
  'Applicant Copy (Paid)',
  'Admit Card',
  'Application Document',
  'Fee Deadline',
  'Payment SMS',
  'Exam Info',
  'User ID Corrected',
] as const;

const KNOWN_PREFIX_SET = new Set(KNOWN_NOTE_PREFIXES.map((p) => p.toLowerCase()));

function matchKnownPrefix(line: string): { prefix: string; value: string } | null {
  const idx = line.indexOf(':');
  if (idx <= 0) return null;
  const candidate = line.slice(0, idx).trim();
  if (!KNOWN_PREFIX_SET.has(candidate.toLowerCase())) return null;
  return { prefix: candidate, value: line.slice(idx + 1).trim() };
}

/**
 * Normalizes multi-line payment instructions into a single Google-Sheet-safe line
 * separated by " | " so line-based note tools and older extension versions never orphan lines.
 */
export function formatPaymentInstructionForStorage(raw: string): string {
  if (!raw) return '';
  const parts = raw
    .split(/\r?\n|\s*\|\s*/)
    .map((segment) => segment.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return parts.join(' | ');
}

/**
 * Expands stored payment instructions back into readable multi-line text for editing.
 */
export function formatPaymentInstructionForDisplay(stored: string): string {
  if (!stored) return '';
  return stored
    .split(/\s*\|\s*|\r?\n/)
    .map((segment) => segment.trim())
    .filter(Boolean)
    .join('\n');
}

function splitInstructionLines(raw: string): string[] {
  if (!raw) return [];
  const rawParts = raw
    .split(/\r?\n|\s*\|\s*/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  // Also expand concise semicolon-separated formats like
  // "1st SMS: NDR ZKGW2VDL to 16222; 2nd SMS: NDR YES <PIN> to 16222"
  const expanded: string[] = [];
  for (const part of rawParts) {
    if (part.includes(';') && /\b(?:1st|2nd|3rd|first|second)\s*-?\s*sms\b/i.test(part)) {
      const subParts = part
        .split(/\s*;\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      expanded.push(...subParts);
    } else {
      expanded.push(part);
    }
  }
  return expanded;
}

function extractNoteBlockValue(notes: string, targetPrefix: string): string {
  if (!notes) return '';
  const targetLower = targetPrefix.toLowerCase();
  const lines = notes.split(/\r?\n/);
  const collected: string[] = [];
  let capturing = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (capturing && targetLower === 'payment sms') continue;
      capturing = false;
      continue;
    }

    const matched = matchKnownPrefix(line);
    if (matched) {
      if (matched.prefix.toLowerCase() === targetLower) {
        if (matched.value) collected.push(matched.value);
        capturing = targetLower === 'payment sms';
      } else {
        if (capturing) break;
        capturing = false;
      }
      continue;
    }

    // Stop capturing if we hit an unprefixed Drive URL line
    if (capturing && /^https:\/\/drive\.google\.com\//i.test(line)) {
      break;
    }
    if (capturing) {
      collected.push(line);
    }
  }

  if (targetLower === 'payment sms') {
    return formatPaymentInstructionForStorage(collected.join('\n'));
  }
  return collected.join(' ').trim();
}

function detectMethodLabel(text: string, applicationFee?: string): string {
  const hay = `${text} ${applicationFee || ''}`.toLowerCase();
  if (/teletalk|16222/.test(hay)) return 'Teletalk Prepaid SMS';
  if (/bkash|বিকাশ/.test(hay)) return 'bKash';
  if (/nagad|নগদ/.test(hay)) return 'Nagad';
  if (/rocket|dbbl|রকেট/.test(hay)) return 'Rocket / DBBL';
  if (/upay|উপায়/.test(hay)) return 'Upay';
  if (/sonali\s*bank|sonali\s*seba|e-?service|সোনালী/.test(hay)) return 'Sonali Bank';
  if (/bank|challan|চ্যা?লান|ট্রেজারি|treasury/.test(hay)) return 'Bank / Challan';
  if (/sms/.test(hay)) return 'SMS Payment';
  return '';
}

function extractInlineExample(text: string): string {
  const m = text.match(/\[\s*Example\s*:\s*([^\]]+)\]/i) || text.match(/\bExample\s*:\s*([^.;\]]+)/i);
  return m?.[1]?.replace(/\s+/g, ' ').trim() || '';
}

function extractInlineReply(text: string): string {
  const m = text.match(/(?:(?:\d(?:st|nd|rd|th)|first|second)\s*-?\s*SMS\s*)?Reply\s*:\s*(.+)$/i);
  return m?.[1]?.trim() || '';
}

function buildCopyText(format: string, example: string, userId: string): string {
  if (example) {
    // Strip trailing punctuation if captured loosely
    return example.replace(/[.,;]+$/, '').trim();
  }
  const cleanFormat = format
    .replace(/\band\s+send\s+sms\s+to\s+\d{3,6}\b.*$/i, '')
    .replace(/\bto\s+\d{3,6}\b.*$/i, '')
    .replace(/<\s*space\s*>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanFormat) return '';
  if (userId) {
    return cleanFormat.replace(/<\s*user\s*id\s*>/gi, userId.trim().toUpperCase());
  }
  return cleanFormat;
}

function parseStepLabel(line: string, index: number): string {
  if (/^(?:1st|first)\b/i.test(line)) return '1st SMS';
  if (/^(?:2nd|second)\b/i.test(line)) return '2nd SMS';
  if (/^(?:3rd|third)\b/i.test(line)) return '3rd SMS';
  return `Step ${index + 1}`;
}

export function parsePaymentMethodFromNotes(
  notes: string,
  fallbackUserId = '',
  applicationFee = ''
): ParsedPaymentMethod {
  const storedDeadline = extractNoteBlockValue(notes, 'Fee Deadline');
  const rawInstructions = extractNoteBlockValue(notes, 'Payment SMS');
  const lines = splitInstructionLines(rawInstructions);

  const shortcodeMatch = `${rawInstructions} ${applicationFee}`.match(
    /\b(?:send\s+sms\s+to|sms\s+to|to)\s+(\d{4,6})\b/i
  );
  const detectedShortcode = shortcodeMatch?.[1] || '';

  const userIdMatch = rawInstructions.match(/\bYour\s+User\s+ID\s*:\s*([A-Z0-9]{4,16})\b/i);
  const detectedUserId = (userIdMatch?.[1] || fallbackUserId || '').trim().toUpperCase();

  let feeDeadline = storedDeadline;
  if (!feeDeadline && rawInstructions) {
    const withinMatch = rawInstructions.match(
      /\bwithin\s+(\d{4}-\d{2}-\d{2}[T\s]+\d{1,2}:\d{2}(?::\d{2})?)/i
    );
    if (withinMatch?.[1]) {
      feeDeadline = withinMatch[1].trim();
    }
  }

  const introLines: string[] = [];
  const smsSteps: PaymentSmsStep[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const isStepHeader =
      /^(?:(?:\d(?:st|nd|rd|th)|first|second|third)\s*-?\s*SMS(?:\s+Format)?\s*:)/i.test(line) &&
      !/^\d(?:st|nd|rd|th)\s*-?\s*SMS\s+Reply\s*:/i.test(line);

    if (isStepHeader) {
      const label = parseStepLabel(line, smsSteps.length);
      const afterColon = line.replace(/^[^:]+:\s*/, '').trim();
      let format = afterColon
        .replace(/\band\s+send\s+sms\s+to\s+\d{3,6}\b.*$/i, '')
        .replace(/\bto\s+\d{3,6}\b.*$/i, '')
        .trim();
      let example = extractInlineExample(line);
      let reply = '';
      const rawLines = [line];

      // Check if the reply or example lives in the immediately following line(s)
      const stepShortcode =
        line.match(/\bto\s+(\d{4,6})\b/i)?.[1] || detectedShortcode;

      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        const nextIsStepHeader =
          /^(?:(?:\d(?:st|nd|rd|th)|first|second|third)\s*-?\s*SMS(?:\s+Format)?\s*:)/i.test(
            nextLine
          ) && !/^\d(?:st|nd|rd|th)\s*-?\s*SMS\s+Reply\s*:/i.test(nextLine);
        if (nextIsStepHeader) break;

        if (/^\[\s*Example\s*:/i.test(nextLine) || /^Example\s*:/i.test(nextLine) || /SMS\s*Reply\s*:/i.test(nextLine)) {
          rawLines.push(nextLine);
          if (!example) example = extractInlineExample(nextLine);
          const nextReply = extractInlineReply(nextLine);
          if (nextReply) reply = reply ? `${reply} ${nextReply}` : nextReply;
          i++;
        } else {
          break;
        }
      }

      if (!format && afterColon) {
        format = afterColon;
      }

      // If PDF printed a placeholder user ID vs job's real User ID, keep example but prefer real User ID when format has <User ID>
      const copyText = buildCopyText(format, example, detectedUserId);

      smsSteps.push({
        label,
        shortcode: stepShortcode,
        format: format || afterColon,
        example,
        copyText,
        reply,
        raw: rawLines.join('\n'),
      });
    } else if (smsSteps.length === 0) {
      introLines.push(line);
    } else {
      // Unmatched trailing line after steps — append to last step raw only if it looks like a reply/note
      if (/reply|returns|pin|password|note/i.test(line) && !smsSteps[smsSteps.length - 1].reply) {
        smsSteps[smsSteps.length - 1].reply = line;
        smsSteps[smsSteps.length - 1].raw += `\n${line}`;
      } else {
        introLines.push(line);
      }
    }
  }

  const detectedMethod = detectMethodLabel(rawInstructions, applicationFee);
  const hasPaymentInfo = Boolean(feeDeadline || rawInstructions);

  return {
    feeDeadline,
    rawInstructions,
    lines,
    intro: introLines.join(' '),
    smsSteps,
    detectedShortcode,
    detectedUserId,
    detectedMethod,
    hasPaymentInfo,
  };
}

/**
 * Replaces or removes "Fee Deadline" and "Payment SMS" blocks inside job.notes
 * while preserving Drive links, exam hints, and user-written notes intact.
 */
export function upsertPaymentMethodInNotes(
  existingNotes: string,
  feeDeadline: string,
  instructions: string
): string {
  const cleanDeadline = feeDeadline.replace(/\s+/g, ' ').trim();
  const cleanInstructions = formatPaymentInstructionForStorage(instructions);

  const lines = (existingNotes || '').split(/\r?\n/);
  const kept: string[] = [];
  let skippingPaymentSmsContinuation = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      skippingPaymentSmsContinuation = false;
      continue;
    }

    const matched = matchKnownPrefix(line);
    if (matched) {
      const lower = matched.prefix.toLowerCase();
      if (lower === 'fee deadline') {
        skippingPaymentSmsContinuation = false;
        continue;
      }
      if (lower === 'payment sms') {
        skippingPaymentSmsContinuation = true;
        continue;
      }
      skippingPaymentSmsContinuation = false;
      kept.push(line);
      continue;
    }

    if (skippingPaymentSmsContinuation) {
      if (/^https:\/\/drive\.google\.com\//i.test(line)) {
        skippingPaymentSmsContinuation = false;
        kept.push(line);
      }
      continue;
    }

    kept.push(line);
  }

  if (cleanDeadline) kept.push(`Fee Deadline: ${cleanDeadline}`);
  if (cleanInstructions) kept.push(`Payment SMS: ${cleanInstructions}`);
  return kept.join('\n');
}
