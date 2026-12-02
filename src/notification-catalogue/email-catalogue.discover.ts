import { EmailCategory } from '../utility/email-provider/email-category.enum';
import type { EmailTemplate } from './email-catalogue';

type Data = Record<string, unknown>;
const s = (v: unknown): string => (v == null ? '' : String(v));

const visitVars = (d: Data) => ({
  first_name: s(d.firstName),
  visit_date: s(d.visitDate),
  service: s(d.service),
});

const visitSample = {
  firstName: 'Tolu',
  visitDate: 'Sunday 22 November',
  service: 'Sunday service · 8:00 am',
  address: '12 Allen Avenue, Ikeja, Lagos',
  directionsUrl: 'https://www.openstreetmap.org/directions?to=6.6%2C3.35',
  cancelUrl: 'https://discuva.org/discover/visits/sample',
};

// Discover emails go to visitors who asked for them, so they always send.
export const DISCOVER_EMAIL_CATALOGUE: Record<string, EmailTemplate> = {
  'discover-visit-confirmed': {
    category: null,
    group: 'Discover',
    label: 'Visit planned',
    description:
      'Sent to someone who plans a visit from your Discover listing.',
    lockedNote:
      'The date, service, address and the link to cancel are always included.',
    subject: "You're expected at {{church_name}}",
    heading: "We're expecting you, {{first_name}}",
    message:
      "<p>Thank you for letting us know you're coming. Someone will look out for you.</p>",
    closing: "<p>We'll send you a reminder the evening before.</p>",
    signoff: 'See you soon,',
    signature: '{{church_name}}',
    preheader: 'Your visit on {{visit_date}} is planned.',
    placeholders: {
      first_name: 'Tolu',
      visit_date: 'Sunday 22 November',
      service: 'Sunday service · 8:00 am',
    },
    toVars: visitVars,
    sampleData: visitSample,
  },
  'discover-visit-reminder': {
    category: null,
    group: 'Discover',
    label: 'Visit reminder',
    description:
      'Sent at 6 pm the evening before a planned visit, unless it was planned less than a day ahead.',
    lockedNote:
      'The date, service, address and the link to cancel are always included.',
    subject: 'See you tomorrow at {{church_name}}',
    heading: 'See you tomorrow, {{first_name}}',
    message:
      "<p>Just a reminder that you're visiting us tomorrow. We're looking forward to meeting you.</p>",
    closing: '',
    signoff: 'See you soon,',
    signature: '{{church_name}}',
    preheader: 'Your visit is tomorrow, {{visit_date}}.',
    placeholders: {
      first_name: 'Tolu',
      visit_date: 'Sunday 22 November',
      service: 'Sunday service · 8:00 am',
    },
    toVars: visitVars,
    sampleData: visitSample,
  },
  'discover-visit-missed': {
    category: null,
    group: 'Discover',
    label: 'Sorry we missed you',
    description:
      "Sent once, the day after a planned visit, when the person wasn't recorded as coming.",
    lockedNote: 'Your next meeting times are always included.',
    subject: 'Sorry we missed you',
    heading: 'Sorry we missed you, {{first_name}}',
    message:
      "<p>We were hoping to see you on {{visit_date}}. Plans change, and you're welcome any time.</p>",
    closing: '',
    signoff: 'With love,',
    signature: '{{church_name}}',
    preheader: "You're welcome any time.",
    placeholders: { first_name: 'Tolu', visit_date: 'Sunday 22 November' },
    toVars: (d) => ({ first_name: s(d.firstName), visit_date: s(d.visitDate) }),
    sampleData: {
      firstName: 'Tolu',
      visitDate: 'Sunday 22 November',
      nextMeetings: ['Sundays · 8:00 am and 10:30 am'],
      listingUrl: 'https://discuva.org/discover/sample',
    },
  },
  'discover-visit-event-cancelled': {
    category: null,
    group: 'Discover',
    label: 'Event cancelled',
    description:
      'Sent to people who planned to attend an event when you cancel it.',
    lockedNote: 'Your reason and a link to your listing are always included.',
    subject: 'Cancelled: {{event_title}}',
    heading: 'Please don’t travel, {{first_name}}',
    message:
      '<p>{{church_name}} has cancelled {{event_title}} on {{event_date}}, so please don’t make the trip. We are sorry for the change of plans.</p>',
    closing: '',
    signoff: 'With apologies,',
    signature: '{{church_name}}',
    preheader: '{{event_title}} on {{event_date}} has been cancelled.',
    placeholders: {
      first_name: 'Tolu',
      event_title: 'Youth Conference',
      event_date: 'Saturday 13 December · 10:00 am',
    },
    toVars: (d) => ({
      first_name: s(d.firstName),
      event_title: s(d.eventTitle),
      event_date: s(d.eventDate),
    }),
    sampleData: {
      firstName: 'Tolu',
      eventTitle: 'Youth Conference',
      eventDate: 'Saturday 13 December · 10:00 am',
      reason: 'The venue is no longer available on this date.',
      listingUrl: 'https://discuva.org/discover/sample',
    },
  },
  'discover-join-approved': {
    category: null,
    group: 'Discover',
    label: 'Join request accepted',
    description:
      "Sent when a group's leaders say yes to someone who asked to join a meeting.",
    lockedNote: 'The date, time and address are always included.',
    subject: "You're welcome at {{church_name}}",
    heading: "You're welcome, {{first_name}}!",
    message:
      '<p>The leaders are happy for you to join us. Here are the details.</p>',
    closing: '<p>Please keep the address to yourself.</p>',
    signoff: 'See you soon,',
    signature: '{{church_name}}',
    preheader: 'Your request to join on {{visit_date}} was accepted.',
    placeholders: {
      first_name: 'Kemi',
      visit_date: 'Thursday 19 November',
      service: 'Prayer meeting · 6:30 pm',
    },
    toVars: visitVars,
    sampleData: {
      ...visitSample,
      firstName: 'Kemi',
      visitDate: 'Thursday 19 November',
      service: 'Prayer meeting · 6:30 pm',
      address: '4 Bode Close, Opebi',
    },
  },
  'discover-join-declined': {
    category: null,
    group: 'Discover',
    label: 'Join request not accepted',
    description:
      "Sent when a group's leaders can't take someone this time. The address is never included.",
    lockedNote: 'Nothing is locked — the whole message is yours.',
    subject: 'About your request to join {{church_name}}',
    heading: 'Thank you, {{first_name}}',
    message:
      "<p>Thank you for asking to join us. We aren't able to welcome new people this time, but we're glad you reached out.</p>",
    closing:
      '<p>You can find other churches and groups near you on Discuva.</p>',
    signoff: 'With love,',
    signature: '{{church_name}}',
    preheader: 'About your request to join.',
    placeholders: { first_name: 'Kemi' },
    toVars: (d) => ({ first_name: s(d.firstName) }),
    sampleData: { firstName: 'Kemi' },
  },
  'discover-visit-staff': {
    category: EmailCategory.FOLLOW_UP,
    label: 'Someone planned a visit',
    description:
      'Sent to admins who can manage follow-up when someone plans a visit or asks to join from Discover.',
    lockedNote:
      "The visitor's name, contact details, date and any note are always included.",
    subject: '{{visitor_name}} plans to visit on {{visit_date}}',
    heading: 'Someone is coming, {{admin_name}}',
    message:
      '<p>{{visitor_name}} found you on Discuva and plans to visit. You can see them under Follow-up → Expected visitors.</p>',
    closing: '',
    signoff: 'God bless you,',
    signature: '{{church_name}}',
    preheader: '{{visitor_name}} plans to visit on {{visit_date}}.',
    placeholders: {
      admin_name: 'Tunde',
      visitor_name: 'Tolu Adebayo',
      visit_date: 'Sunday 22 November',
    },
    toVars: (d) => ({
      admin_name: s(d.adminName),
      visitor_name: s(d.visitorName),
      visit_date: s(d.visitDate),
    }),
    sampleData: {
      adminName: 'Tunde',
      visitorName: 'Tolu Adebayo',
      visitDate: 'Sunday 22 November',
      service: 'Sunday service · 8:00 am',
      email: 'tolu@example.com',
      phone: '0803 000 0000',
      note: null,
      isRequest: false,
    },
  },
};
