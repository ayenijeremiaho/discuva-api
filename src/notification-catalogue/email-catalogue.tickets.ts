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
  'ticket-event-cancelled': {
    category: null,
    group: 'Event tickets',
    label: 'Event cancelled',
    description:
      'Sent to everyone with a ticket or free place when you cancel the event.',
    lockedNote:
      'Your reason, what they paid, that your church received the money and will refund them, and how to reach you are always included.',
    subject: 'Cancelled: {{event_title}}',
    heading: 'This event is cancelled',
    message:
      '<p>Hi {{first_name}}, {{event_title}} on {{event_date}} has been cancelled. We are sorry for the disappointment.</p>',
    closing: '',
    signoff: 'With apologies,',
    signature: '{{church_name}}',
    preheader: '{{event_title}} on {{event_date}} has been cancelled.',
    placeholders: {
      first_name: 'Ada',
      event_title: 'Night of Worship',
      event_date: 'Friday 20 November · 7:00 pm',
    },
    toVars: ticketVars,
    sampleData: {
      ...ticketSample,
      reason:
        "The venue is no longer available on this date. We're sorry, and we hope to see you at a future event.",
      churchName: 'Grace Chapel',
      contactEmail: 'events@example.org',
      amountPaid: '₦10,000',
      paid: 'yes',
    },
  },
  'ticket-refund-sent': {
    category: null,
    group: 'Event tickets',
    label: 'Refund sent',
    description:
      'Sent after a cancelled event, when you mark someone’s order refunded.',
    lockedNote:
      'The amount, the ticket code and how to reach you are always included.',
    subject: 'Your refund for {{event_title}}',
    heading: 'Your refund is on its way, {{first_name}}',
    message:
      '<p>We have sent your refund for {{event_title}}. Depending on your bank, it can take a few days to reach you.</p>',
    closing: '',
    signoff: 'Thank you for your patience,',
    signature: '{{church_name}}',
    preheader: 'Your refund for {{event_title}} has been sent.',
    placeholders: {
      first_name: 'Ada',
      event_title: 'Night of Worship',
      event_date: 'Friday 20 November · 7:00 pm',
    },
    toVars: ticketVars,
    sampleData: {
      ...ticketSample,
      churchName: 'Grace Chapel',
      contactEmail: 'events@example.org',
      amountPaid: '₦10,000',
    },
  },
  'public-gift-receipt': {
    category: null,
    group: 'Public giving page',
    label: 'Gift receipt',
    description:
      'Sent to someone who gives on your public giving page, without an account.',
    lockedNote:
      'The amount, what it was for, the date, the GIV- reference and how to reach you are always included.',
    subject: 'Thank you for your gift to {{church_name}}',
    heading: 'Thank you, {{first_name}}',
    message:
      '<p>We received your gift. Thank you for your generosity and for supporting the work of {{church_name}}.</p>',
    closing: '',
    signoff: 'With gratitude,',
    signature: '{{church_name}}',
    preheader: 'We received your gift of {{amount}}.',
    placeholders: { first_name: 'Tolu', amount: '₦5,000' },
    toVars: (d) => ({ first_name: s(d.firstName), amount: s(d.amount) }),
    sampleData: {
      firstName: 'Tolu',
      amount: '₦5,000',
      purpose: 'Offering',
      giftDate: '26 November 2026',
      reference: 'GIV-GC-7K4Q',
      churchName: 'Grace Chapel',
      contactEmail: 'giving@example.org',
    },
  },
};
