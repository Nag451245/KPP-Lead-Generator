import writeExcelFile from 'write-excel-file/node'
import { listAwards, listCompanies, listEmails, listRuns, money } from './db.js'

const day = s => (s ? new Date(s).toLocaleDateString('en-CA') : '')
const col = (header, value, width = 18) => ({ header, value, width })

const SHEETS = {
  Awards: [listAwards, [
    col('Status', r => r.status), col('Award date', r => r.awarded), col('Date first seen', r => day(r.first_seen)), col('Portal', r => r.portal, 10), col('Tender number', r => r.tender_number, 28),
    col('Tender name', r => r.tender_name, 40), col('Category', r => r.category, 12), col('Procuring entity', r => r.entity, 30),
    col('Location', r => r.location), col('Published date', r => r.published), col('Closing date', r => r.closing),
    col('Group', r => r.grp), col('Item code', r => r.item_code), col('Item name', r => r.item_name, 30), col('Quantity', r => r.quantity, 10),
    col('Bidder', r => r.bidder, 25), col('Company', r => r.company, 35), col('Email', r => r.email, 30), col('Phone', r => r.phone), col('Bidder as shown on portal', r => r.bidder_raw, 40),
    col('Bid number', r => r.bid_number), col('Bid amount', r => money(r.bid_amount) ?? r.bid_amount),
    col('Negotiated amount', r => money(r.negotiated_amount) ?? r.negotiated_amount), col('Tender estimate', r => r.est_value)]],
  Companies: [listCompanies, [
    col('Company', r => r.name, 35), col('Contact person', r => r.contact, 25), col('Email', r => r.email, 30), col('Phone', r => r.phone),
    col('Website', r => r.website, 30), col('Address', r => r.address, 40), col('Source', r => r.email_source, 35), col('Date verified', r => r.verified_on), col('Awards won', r => r.awards_won, 12),
    col('Stage', r => r.stage ?? 'new'), col('Follow up on', r => r.follow_up), col('Notes', r => r.notes, 40), col('Contact status', r => r.status)]],
  'Email log': [listEmails, [
    col('Company', r => r.company, 35), col('Tender number', r => r.tender_number, 28), col('Subject', r => r.subject, 45),
    col('Status', r => r.status), col('Approved by', r => r.approved_by), col('Sent date', r => day(r.sent_on)), col('Result', r => r.result, 30),
    col('Opted out', r => (r.company_status === 'opted_out' ? 'Yes' : 'No'), 10)]],
  'Run log': [listRuns, [
    col('Date', r => day(r.started)), col('Portal', r => r.portal, 10), col('Category', r => r.category, 12), col('Found', r => r.found, 8),
    col('New', r => r.added, 8), col('Skipped', r => r.skipped, 8), col('Failed', r => r.failed, 8), col('Status', r => r.status),
    col('Notes', r => r.notes, 50)]],
}

// The workbook is rebuilt from the database each time, so edits to an old copy can never cause duplicates.
// The filters narrow the Awards sheet only.
export const workbook = (db, filters) => writeExcelFile(Object.entries(SHEETS).map(([sheet, [rows, cols]]) => ({
  sheet,
  stickyRowsCount: 1,
  columns: cols.map(c => ({ width: c.width })),
  data: [
    cols.map(c => ({ value: c.header, fontWeight: 'bold' })),
    ...rows(db, filters).map(r => cols.map(c => c.value(r) || (c.value(r) === 0 ? 0 : null))),
  ],
}))).toBuffer()
