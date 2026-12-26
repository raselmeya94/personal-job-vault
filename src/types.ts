export type ApplicationStatus =
  | 'Studying'
  | 'Past Deadline - Needs Setup'
  | 'Applied - Payment Pending'
  | 'Paid & Confirmed'
  | 'Admit Card Ready'
  | 'Exam Done'
  | 'Expired';

export type PaymentStatus = 'Unpaid' | 'Pending' | 'Paid';

export interface JobRecord {
  id: string;
  rowNumber?: number; // 1-based row index inside the Google Sheet
  organization: string;
  postName: string;
  circularRef: string;
  grade: string;
  salary: string;
  vacancies: string;
  startDate: string;
  endDate: string;
  qualifications: string;
  ageLimit: string;
  applicationFee: string;
  applyUrl: string;
  status: ApplicationStatus;
  paymentStatus: PaymentStatus;
  paymentRef: string;
  userId: string;
  password: string;
  notes: string;
  updatedAt: string;
  appliedAt: string;
}

export interface ExtractedPostSummary {
  serialNo?: string;
  postName: string;
  grade: string;
  salary: string;
  vacancies: string;
  qualifications: string;
  applicationFee: string;
}

export interface ExtractedCircular {
  organization: string;
  postName: string;
  circularRef: string;
  grade: string;
  salary: string;
  vacancies: string;
  startDate: string;
  endDate: string;
  qualifications: string;
  ageLimit: string;
  applicationFee: string;
  applyUrl: string;
  admitCardHint: string;
  additionalPosts: ExtractedPostSummary[];
}

export type ApplicantDocumentType =
  | 'applicant_unpaid'
  | 'applicant_paid'
  | 'admit_card'
  | 'unknown';

export interface ExtractedApplicantCopy {
  documentType: ApplicantDocumentType;
  organization: string;
  postName: string;
  postNameEnglish: string;
  postNameBangla: string;
  circularRef: string;
  userId: string;
  paymentStatus: 'Unpaid' | 'Pending' | 'Paid' | 'Unknown';
  appliedAt: string;
  feeDeadline: string;
  paymentInstruction: string;
  examDateHint: string;
  applicantName: string;
}

export interface AutofillProfile {
  fullName: string;
  fatherName: string;
  motherName: string;
  dateOfBirth: string;
  gender: string;
  nationality: string;
  nidNumber: string;
  email: string;
  phone: string;
  presentAddress: string;
  permanentAddress: string;
  sscBoard: string;
  sscYear: string;
  sscGpa: string;
  hscBoard: string;
  hscYear: string;
  hscGpa: string;
  graduationDegree: string;
  graduationUniversity: string;
  graduationYear: string;
  graduationCgpa: string;
  mastersDegree: string;
  mastersUniversity: string;
  mastersYear: string;
  mastersCgpa: string;
  quota: string;
  skills: string;
}

export interface SpreadsheetSummary {
  id: string;
  name: string;
  url: string;
  modifiedTime?: string;
}

export interface SheetMetadata {
  spreadsheetId: string;
  title: string;
  url: string;
  applicationsTabName: string;
  applicationsTabId: number;
  profileTabName: string | null;
  profileTabId: number | null;
}

export const EMPTY_AUTOFILL_PROFILE: AutofillProfile = {
  fullName: '',
  fatherName: '',
  motherName: '',
  dateOfBirth: '',
  gender: '',
  nationality: '',
  nidNumber: '',
  email: '',
  phone: '',
  presentAddress: '',
  permanentAddress: '',
  sscBoard: '',
  sscYear: '',
  sscGpa: '',
  hscBoard: '',
  hscYear: '',
  hscGpa: '',
  graduationDegree: '',
  graduationUniversity: '',
  graduationYear: '',
  graduationCgpa: '',
  mastersDegree: '',
  mastersUniversity: '',
  mastersYear: '',
  mastersCgpa: '',
  quota: '',
  skills: '',
};

export const APPLICATION_STATUSES: ApplicationStatus[] = [
  'Studying',
  'Past Deadline - Needs Setup',
  'Applied - Payment Pending',
  'Paid & Confirmed',
  'Admit Card Ready',
  'Exam Done',
  'Expired',
];

export const PAYMENT_STATUSES: PaymentStatus[] = ['Unpaid', 'Pending', 'Paid'];

export interface GovJobOrgSummary {
  id: number;
  name: string;
  nameBn: string;
  shortName: string;
  logoUrl: string;
  website: string;
  openings: number;
  posts: Array<{ id: number; postName: string; postNameBn: string }>;
}

export interface GovJobPostSummary {
  id: number;
  jobCode: string;
  postName: string;
  postNameBn: string;
  vacancies: string;
  startDate: string;
  endDate: string;
  applyUrl: string;
  orgId: number;
  orgName: string;
  orgNameBn: string;
  shortName: string;
  logoUrl: string;
  website: string;
}

export interface GovJobDetails extends GovJobPostSummary {
  circularRef: string;
  ageLimit: string;
  circularPdfUrl: string;
  teletalkUrl: string;
}

export const APPLICATION_HEADERS = [
  'ID',
  'Organization',
  'Post Name',
  'Circular Ref',
  'Grade',
  'Salary',
  'Vacancies',
  'Start Date',
  'End Date',
  'Qualifications',
  'Age Limit',
  'Application Fee',
  'Apply URL',
  'Status',
  'Payment Status',
  'Payment Ref',
  'User ID',
  'Password',
  'Notes / Admit Hint',
  'Updated At',
  'Applied At',
] as const;
