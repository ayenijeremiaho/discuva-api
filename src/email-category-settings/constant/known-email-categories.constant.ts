import { EmailCategory } from '../../utility/email-provider/email-category.enum';

// Always sent: no switch for the church, no opt-out for the member, no daily limit.
export const ESSENTIAL_EMAIL_CATEGORIES: ReadonlySet<EmailCategory> = new Set([
  EmailCategory.LOGIN_ALERT,
  EmailCategory.GIVING_RECEIPT,
]);

export interface KnownEmailCategory {
  label: string;
  description: string;
}

export const KNOWN_EMAIL_CATEGORIES: Record<EmailCategory, KnownEmailCategory> =
  {
    [EmailCategory.ATTENDANCE_CHECKIN]: {
      label: 'Attendance Check-in Confirmations',
      description: 'Sent to a member after checking in to a service.',
    },
    [EmailCategory.BIRTHDAY]: {
      label: 'Birthday Wishes',
      description: 'Sent to members on their birthday.',
    },
    [EmailCategory.EVENT_REMINDER]: {
      label: 'Event Reminders',
      description: 'Sent ahead of an upcoming service or event.',
    },
    [EmailCategory.PRAYER_REMINDER]: {
      label: 'Prayer Reminders',
      description: 'Sent to remind members of their prayer schedule slot.',
    },
    [EmailCategory.FOLLOW_UP]: {
      label: 'First-Timer Follow-Up',
      description: 'Sent as part of the new-visitor follow-up pipeline.',
    },
    [EmailCategory.ASSET_ALERTS]: {
      label: 'Asset Alerts',
      description:
        'Overdue checkouts, warranty and vehicle document expiry, maintenance reminders.',
    },
    [EmailCategory.GIVING_RECEIPT]: {
      label: 'Giving Receipts',
      description:
        'Sent to a member confirming a tithe, offering, or pledge payment.',
    },
    [EmailCategory.FINANCE_ALERTS]: {
      label: 'Finance Alerts',
      description:
        'Budget utilization and pledge-reminder alerts to finance staff.',
    },
    [EmailCategory.SESSION_REPORT]: {
      label: 'Service Session Reports',
      description:
        'Sent after a live service session ends, summarizing what happened.',
    },
    [EmailCategory.INCIDENT_REPORT]: {
      label: 'Incident Reports',
      description: 'Sent when an incident report is filed.',
    },
    [EmailCategory.CHILDREN_CHURCH]: {
      label: "Children's Church Notifications",
      description:
        "Check-in/pickup and related children's church notifications.",
    },
    [EmailCategory.LOGIN_ALERT]: {
      label: 'Login Alerts',
      description:
        'Sent the first time a member logs in from a new device — not on every login.',
    },
    [EmailCategory.SERVICE_PROGRAMME_ASSIGNMENT]: {
      label: 'Service Programme Assignments',
      description:
        'Sent to a worker when assigned a slot in a service programme.',
    },
    [EmailCategory.PASTOR_FEEDBACK]: {
      label: 'Pastor Feedback',
      description: 'Weekly feedback requests and reminders to clergy/HODs.',
    },
    [EmailCategory.MEMBERSHIP_ANNIVERSARY]: {
      label: 'Membership Anniversary',
      description: 'Sent to members on their church membership anniversary.',
    },
    [EmailCategory.ASSIGNMENT_REMINDER]: {
      label: 'Assignment Due Reminders',
      description:
        'Sent to class enrollees (members and guests) ahead of an assignment due date, if they have not yet submitted.',
    },
    [EmailCategory.CLASS_SESSION_REMINDER]: {
      label: 'Class Session Reminders',
      description:
        "Sent to class enrollees (members and guests) ahead of a class's next scheduled session/meeting time.",
    },
    [EmailCategory.FORM_SUBMISSION]: {
      label: 'Form Submission Notifications',
      description:
        'Sent to admins with Forms access when a member or public submission comes in, for forms with this turned on.',
    },
    [EmailCategory.SUNDAY_SCHOOL_QA]: {
      label: 'Sunday School Q&A',
      description:
        'Sent when a student asks a Sunday School question and when a teacher answers it.',
    },
    [EmailCategory.SUNDAY_SCHOOL_ATTENDANCE]: {
      label: 'Sunday School Attendance',
      description:
        'Push to class members when check-in opens for their session, and a weekly note to teachers about members who keep missing class.',
    },
    [EmailCategory.TRAINING_CLASSES]: {
      label: 'Training Class Updates',
      description:
        'Push to members when their request to join a training class is approved or declined, and when their certificate is ready.',
    },
    [EmailCategory.DEPARTMENT_GOAL_ACTIVITY]: {
      label: 'Department Goal Approval & Comments',
      description:
        'Sent to a HOD/Deputy-HOD when an approval decision or comment is posted on their department’s goals.',
    },
    [EmailCategory.EVANGELISM]: {
      label: 'Evangelism Outreach & Converts',
      description:
        'Push to workers when they are added to an outreach team or a convert is assigned to them for follow-up.',
    },
    [EmailCategory.NOTES]: {
      label: 'Notes Reminders',
      description:
        'Push to members the evening after a service they attended, and on Monday morning about what they planned to do that week. Members can also turn these off themselves.',
    },
    [EmailCategory.BIBLE_GAMES]: {
      label: 'Bible Games',
      description:
        'Push to members when someone challenges them to a Guess the Bible Character duel, when it is their turn, and when a duel ends.',
    },
    [EmailCategory.LIVE_SERVICE_ALERTS]: {
      label: 'Live Service Alerts',
      description:
        "Push during a live service: to whoever has a part when they're next, on, nearly out of time and over; to the front desk team when an item runs over or a pause is left on; and when a service is left running past its end. Members can also turn these off themselves.",
    },
    [EmailCategory.PRAYER_REQUESTS]: {
      label: 'Prayer Request Updates',
      description:
        'Sent to a member when the prayer team marks their request as prayed for, and when it is marked answered (with an invitation to share a testimony).',
    },
    [EmailCategory.FACILITY_RENTAL]: {
      label: 'Facility Rental Updates',
      description:
        'Sent to the renter when a booking is confirmed or not approved, when a payment is received or a caution deposit refunded, and the day before the booking.',
    },
    [EmailCategory.FELLOWSHIPS]: {
      label: 'Fellowship Updates',
      description:
        "Reminders to a fellowship's members before each meeting (timing set under Reminder Settings), and a note to the leader when a member has missed three meetings in a row.",
    },
    [EmailCategory.TEAM_PULSE]: {
      label: 'Team Pulse',
      description:
        'App notifications to a department when its lead opens a team check-in, and a reminder before a required one closes.',
    },
    [EmailCategory.TEAM_SPACES]: {
      label: 'Team Spaces',
      description:
        "Messages from team spaces: a leader's new post, a reply, an @tag, one evening summary of anything unread, and meeting invitations, summaries and action reminders.",
    },
    [EmailCategory.COMMUNITY]: {
      label: 'Community',
      description:
        "App notifications from the Community space: a moderator's new post, replies to your posts, @tags, reports for moderators, and a note when a moderator removes your post.",
    },
    [EmailCategory.SERVING_ROTA]: {
      label: 'Serving Rota',
      description:
        'App notifications to workers when they are put on (or taken off) the rota, reminders before they serve, and cover requests from teammates.',
    },
  };
