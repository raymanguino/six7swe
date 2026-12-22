import { FastifyRequest, FastifyReply } from 'fastify';
import { EmailDeliveryError, sendEmail } from '../../services/emailService';
import { EmailConfigError, getContactRecipient } from '../../config/email';

const INPUT_LIMITS = {
  name: 100,
  email: 254,
  company: 200,
  message: 5000,
} as const;

// Simple email regex for basic validation
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sanitizeString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

export interface ContactSubmission {
  name: string;
  email: string;
  company: string;
  message: string;
}

/**
 * Validates and sanitizes a contact form body. A body that is not an object is
 * invalid like any other (the handler answers 400).
 */
export function validateContactBody(body: unknown): ContactSubmission | { error: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { error: 'Invalid request body' };
  }
  const raw = body as Record<string, unknown>;
  const name = sanitizeString(raw.name, INPUT_LIMITS.name);
  const email = sanitizeString(raw.email, INPUT_LIMITS.email);
  const company = sanitizeString(raw.company, INPUT_LIMITS.company);
  const message = sanitizeString(raw.message, INPUT_LIMITS.message);
  if (!name) return { error: 'Name is required' };
  if (!email) return { error: 'Email is required' };
  if (!message) return { error: 'Message is required' };
  if (!EMAIL_REGEX.test(email)) return { error: 'Invalid email format' };
  return { name, email, company, message };
}

export async function contactHandler(request: FastifyRequest, reply: FastifyReply) {
  try {
    const submission = validateContactBody(request.body);
    if ('error' in submission) {
      return reply.code(400).send({ error: submission.error });
    }
    const { name, email, company, message } = submission;

    const recipientEmail = getContactRecipient();
    if (!recipientEmail) {
      // Without a recipient the form is off, not broken.
      request.log.warn('Contact form unavailable: CONTACT_TO_EMAIL is not an email address');
      return reply.code(503).send({ error: 'The contact form is not available right now' });
    }

    const subject = `Contact form: ${name}`;
    const bodyText = [
      `From: ${name} <${email}>`,
      company ? `Company: ${company}` : null,
      '',
      message,
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await sendEmail({
        to: recipientEmail,
        replyTo: email,
        subject,
        text: bodyText,
      });
    } catch (error) {
      if (error instanceof EmailConfigError) {
        request.log.error({ error: error.message }, 'Email is not configured');
        return reply.code(500).send({ error: 'Failed to process contact form' });
      }
      if (error instanceof EmailDeliveryError) {
        request.log.error({ error: error.providerMessage }, 'Resend email failed');
        return reply.code(500).send({ error: 'Failed to send message. Please try again later.' });
      }
      throw error;
    }

    request.log.info({ name, email }, 'Contact form submission sent');
    return reply.code(200).send({
      success: true,
      message: 'Your message has been received. Thank you for reaching out!',
    });
  } catch (error) {
    request.log.error(error, 'Error in contact handler');
    return reply.code(500).send({ error: 'Failed to process contact form' });
  }
}
