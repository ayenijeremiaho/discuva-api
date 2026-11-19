import type { EmailTemplate } from './email-catalogue';

type Data = Record<string, unknown>;
const s = (v: unknown): string => (v == null ? '' : String(v));

const ticketVars = (d: Data) => ({
  first_name: s(d.firstName),
  event_title: s(d.eventTitle),
  event_date: s(d.eventDate),
});

const ticketSample = {
  firstName: 'Ada',
  eventTitle: 'Night of Worship',
  eventDate: 'Friday 20 November · 7:00 pm',
  venue: 'Grace Chapel Hall, 12 Allen Avenue, Ikeja',
  reference: 'TKT-NW-7K4Q',
  lines: ['2 × Regular', '1 × Free registration'],
  total: '₦10,000',
  ticketUrl: 'https://discuva.org/tickets/sample',
  refundPolicy:
    'Refunds up to 48 hours before the event. If we cancel or move the event, everyone is refunded in full.',
};

// Ticket emails go to people who bought or registered, from the church's own email account.
export const TICKETS_EMAIL_CATALOGUE: Record<string, EmailTemplate> = {
  'ticket-confirmed': {
    category: null,
    group: 'Event tickets',
    label: 'Ticket confirmation',
    description:
      'Sent when someone buys a ticket or registers for an event on Discover.',
    lockedNote:
      'The event, date, place, tickets, ticket code, the link to the ticket and your refund policy are always included.',
    subject: 'Your tickets for {{event_title}}',
    heading: "You're going, {{first_name}}!",
    message:
      '<p>Thank you. Show your ticket code or QR at the door; one code covers everyone on this order.</p>',
    closing: '',
    signoff: 'See you there,',
    signature: '{{church_name}}',
    preheader: 'Your tickets for {{event_title}} on {{event_date}}.',
    placeholders: {
      first_name: 'Ada',
      event_title: 'Night of Worship',
      event_date: 'Friday 20 November · 7:00 pm',
    },
    toVars: ticketVars,
    sampleData: ticketSample,
  },
  'ticket-reminder': {
    category: null,
    group: 'Event tickets',
    label: 'Event reminder',
    description: 'Sent the day before an event to everyone with a ticket.',
    lockedNote:
      'The event, date, place, ticket code and the link to the ticket are always included.',
    subject: 'Tomorrow: {{event_title}}',
    heading: 'See you tomorrow, {{first_name}}',
    message: '<p>Just a reminder that {{event_title}} is tomorrow.</p>',
    closing: '',
    signoff: 'See you there,',
    signature: '{{church_name}}',
    preheader: '{{event_title}} is tomorrow, {{event_date}}.',
    placeholders: {
      first_name: 'Ada',
      event_title: 'Night of Worship',
      event_date: 'Friday 20 November · 7:00 pm',
    },
    toVars: ticketVars,
    sampleData: ticketSample,
  },
  'ticket-buyer-message': {
    category: null,
    group: 'Event tickets',
    label: 'Message to ticket holders',
    description:
      'What you write under Tickets → Message buyers, with the event and their ticket details.',
    lockedNote:
      'The event, ticket code and link are always included; promotions also carry an unsubscribe link.',
    subject: '{{event_title}}: {{message_subject}}',
    heading: '',
    message: '{{message_body}}',
    closing: '',
    signoff: '',
    signature: '{{church_name}}',
    preheader: '{{message_subject}}',
    placeholders: {
      first_name: 'Ada',
      event_title: 'Night of Worship',
      message_subject: 'change of time',
      message_body: 'Doors now open at 6:00 pm, not 6:30.',
    },
    toVars: (d) => ({
      ...ticketVars(d),
      message_subject: s(d.messageSubject),
      message_body: s(d.messageBody),
    }),
    sampleData: {
      ...ticketSample,
      messageSubject: 'change of time',
      messageBody: 'Doors now open at 6:00 pm, not 6:30.',
      unsubscribeUrl: '',
    },
  },
};
