'use strict';
// First-run content: districts, visit types, products and starter training modules.
// Each block runs only when its table is empty, so admin edits are never overwritten.
// Product points below are starting values: set your real numbers in Admin → Products & points.
const db = require('./db');

// Starter territories for a new install: [city, state, tier]. The admin adds the rest under Territories.
const DISTRICTS = [
  ['Ahmedabad', 'Gujarat', 1], ['Bengaluru', 'Karnataka', 1], ['Chennai', 'Tamil Nadu', 1], ['Delhi', 'Delhi', 1],
  ['Hyderabad', 'Telangana', 1], ['Kolkata', 'West Bengal', 1], ['Mumbai', 'Maharashtra', 1], ['Pune', 'Maharashtra', 1],
  ['Mysuru', 'Karnataka', 2], ['Dakshina Kannada (Mangaluru)', 'Karnataka', 2], ['Dharwad (Hubballi-Dharwad)', 'Karnataka', 2],
  ['Belagavi', 'Karnataka', 2], ['Kalaburagi', 'Karnataka', 2], ['Davanagere', 'Karnataka', 2], ['Ballari', 'Karnataka', 2],
  ['Shivamogga', 'Karnataka', 2], ['Tumakuru', 'Karnataka', 2],
  ['Udupi', 'Karnataka', 3], ['Hassan', 'Karnataka', 3], ['Mandya', 'Karnataka', 3], ['Bengaluru Rural', 'Karnataka', 3],
];

const VISIT_TYPES = [
  ['first_visit', 'First visit to a new school', 50, 1],
  ['follow_up', 'Follow-up visit', 20, 2],
  ['principal_meeting', 'Meeting with principal / management', 100, 3],
  ['demo', 'Product demo conducted', 150, 4],
  ['proposal', 'Proposal or quotation shared', 80, 5],
  ['event', 'School event, PTM or Kaushal Mela stall', 60, 6],
  ['call', 'Phone or video call', 5, 7],
];

const PRODUCTS = [
  {
    name: 'VINC Lab · Kaushal Bodh LMS', short: 'LMS licence for CBSE Grades 6–8',
    description: "NCERT's Kaushal Bodh activity books as a ready-to-run skill programme: 18 projects, 144 guided activities, auto-marked quizzes, one-tap teacher rubrics, digital portfolios, and dashboards for students, parents, teachers and the school. Schools run it under their own name and colours.",
    price_note: 'Annual school licence', points_mode: 'percent', points_value: 10, unit_label: 'of contract value', sort: 1,
  },
  {
    name: 'Composite Skill Lab setup', short: 'Hands-on lab for a CBSE school',
    description: 'Robotics, electronics, 3D design, IoT and AI equipment for a school lab, so the school meets the CBSE Composite Skill Lab guidelines before the August 2027 deadline. Confirm scope and pricing with the VINC team for each school.',
    price_note: 'One-time setup + annual support', points_mode: 'percent', points_value: 5, unit_label: 'of contract value', sort: 2,
  },
  {
    name: 'Learning Centre · Building (Grades 6–8)', short: 'Weekend programme, ₹18,000',
    description: 'Hands-on robotics, electronics and coding at the VINC Learning Centre in Bengaluru, a mentor at every bench. Project portfolio, skills report card and a verified certificate.',
    price_note: '₹18,000 per student', points_mode: 'fixed', points_value: 1000, unit_label: 'per enrolment', sort: 3,
  },
  {
    name: 'Learning Centre · Applied AI (Grades 9–12)', short: 'Weekend programme, ₹24,000',
    description: 'Applied AI, machine learning and IoT projects for Grades 9–12 at the VINC Learning Centre.',
    price_note: '₹24,000 per student', points_mode: 'fixed', points_value: 1500, unit_label: 'per enrolment', sort: 4,
  },
];

const MODULES = [
  {
    title: 'Welcome to VINC', category: 'Know VINC', minutes: 10, sort: 1,
    summary: 'What VINC builds, who it is for, and the products you will offer schools.',
    body: `## Learn by building

VINC brings the hands-on side of skill education under one roof: a Bengaluru studio where students build, and an LMS that schools run under their own name.

## VINC Lab · Kaushal Bodh LMS
- Turns NCERT's **Kaushal Bodh** activity books into a ready-to-run skill programme for **CBSE Grades 6–8**.
- **18 projects** across Grades 6, 7 and 8, all live, with **144 guided activities** linked to textbook pages.
- **4 dashboards**: students, parents, teachers and the school.
- Auto-marked quizzes, one-tap teacher rubrics, digital portfolios and a Kaushal Mela countdown.
- **Your brand**: schools run it under their own name and colours.
- Website: lms.vinc-lab.com

## VINC Learning Centre
- A skills studio in Bengaluru: robotics, electronics, coding and AI for **Grades 6–12 on weekends**, and job-oriented career courses for undergraduates on weekdays.
- **Building (Grades 6–8): ₹18,000** per programme. **Applied AI (Grades 9–12): ₹24,000** per programme.
- 4 × 25 weekend batches, a mentor at every bench. Free demo classes come first.
- Every student leaves with a project portfolio, a skills report card and a verified skill certificate.
- Website: vinc-lab.com

## Composite Skill Labs
VINC also helps schools set up the hands-on lab CBSE now expects: robotics and automation, computational thinking, basic electronics, 3D design, Internet of Things and machine learning.`,
    questions: [
      ['Which grades does the Kaushal Bodh LMS cover?', ['Grades 1–5', 'Grades 6–8', 'Grades 11–12', 'Undergraduates'], 1],
      ['How many Kaushal Bodh projects are live on VINC Lab?', ['6', '12', '18', '144'], 2],
      ['Who gets a dashboard on VINC Lab?', ['Only teachers', 'Students and teachers', 'Students, parents, teachers and the school', 'Only the school principal'], 2],
      ['What does the Applied AI programme (Grades 9–12) at the Learning Centre cost?', ['₹12,000', '₹18,000', '₹24,000', 'It is free'], 2],
    ],
  },
  {
    title: 'Why schools need VINC now', category: 'Know VINC', minutes: 8, sort: 2,
    summary: 'The CBSE skill-education timeline that makes every school a prospect, and what you must never claim.',
    body: `## Skill education is now part of every CBSE school year
CBSE has made skill education mandatory in Grades 6–8 with NCERT's Kaushal Bodh books, and a skill subject in Class 9 from 2026–27. Most schools have the books. Few have the labs, kits, trained teachers or a way to run, track and grade it all. That is the gap VINC fills.

## The timeline to use in every pitch
- **Oct 2025 · Skill-81/2025**: Kaushal Bodh skill education is made mandatory in Grades 6–8.
- **Mar 2026 · Skill-13/2026**: guidelines for Composite Skill Labs in every school.
- **2026–27 (this session)**: Kaushal Bodh is in the timetable. Grades 6, 7 and 8 are live on VINC Lab.
- **Nov 2026**: the VINC Learning Centre opens in Bengaluru.
- **Aug 2027 · deadline**: Composite Skill Labs due in all existing CBSE schools.

Every CBSE middle-schooler now has about **110 hours of skill work a year**.

## What you must never claim
Kaushal Bodh and Kaushal Vikas are NCERT textbooks. **VINC is an independent provider and is not affiliated with or endorsed by NCERT or CBSE.** Never say or imply otherwise, in person, on WhatsApp or in any document.`,
    questions: [
      ['By when are Composite Skill Labs due in all existing CBSE schools?', ['March 2026', 'November 2026', 'August 2027', 'There is no deadline'], 2],
      ['A principal asks if VINC is a CBSE partner. What is the right answer?', ['Yes, VINC is CBSE-approved', 'VINC is an independent provider, not affiliated with or endorsed by NCERT or CBSE', 'VINC is part of NCERT', 'Say nothing and change the topic'], 1],
      ['How many hours of skill work a year does every CBSE middle-schooler now have?', ['About 20', 'About 50', 'About 110', 'About 300'], 2],
    ],
  },
  {
    title: 'The school visit playbook', category: 'Selling', minutes: 12, sort: 3,
    summary: 'Who to meet, the 20-minute pitch, handling objections and logging feedback the same day.',
    body: `## Before the visit
- Look the school up: board (CBSE first), strength in Grades 6–8, whether it already has a lab.
- Carry the brochure and have the LMS demo ready on your phone or laptop.
- Dress neatly. Arrive 10 minutes early.

## Who to meet
1. **Principal or management**: decides and signs.
2. **Academic coordinator**: runs the timetable.
3. **Skill / ATL / computer teacher**: will use VINC every week. Win them over.

## The 20-minute pitch
1. **The mandate** (2 min): Kaushal Bodh is compulsory for Grades 6–8; Composite Skill Labs are due by Aug 2027.
2. **The problem** (3 min): books are here, but labs, trained teachers and grading are not.
3. **The demo** (10 min): a student project, a teacher rubric, the school dashboard in the school's own colours.
4. **The ask** (5 min): a free demo class for one section, or a proposal for the year.

## Common objections
- *"We already have the books."* The LMS turns the books into guided projects with rubrics and portfolios, and saves teachers hours of grading.
- *"We don't have trained teachers."* Every activity is guided step by step, and teachers grade with one-tap rubrics.
- *"Budget is tight this year."* Start with the LMS for Grades 6–8 and add the lab before the 2027 deadline.

## After the visit
Log the visit **the same day**: who you met, what they said, interest level, objections, and the next follow-up date. Follow up within **7 days**. Good notes win schools, and every logged visit earns points.`,
    questions: [
      ['Who usually decides and signs for the school?', ['The skill teacher', 'The principal or management', 'The receptionist', 'The parents'], 1],
      ['When should you log a visit in the portal?', ['At the end of the month', 'The same day', 'Only if the school signs', 'Only when admin asks'], 1],
      ['A school says "We already have the Kaushal Bodh books." A good answer is:', ['Then they don\'t need anything', 'The LMS turns the books into guided projects with rubrics, portfolios and dashboards', 'The books are outdated', 'Offer a big discount immediately'], 1],
      ['Within how many days should you follow up after a visit?', ['7 days', '30 days', '90 days', 'Never'], 0],
    ],
  },
  {
    title: 'Code of conduct, exclusivity and payouts', category: 'Rules', minutes: 8, sort: 4,
    summary: 'Your city and your schools, honest logging, pricing rules, client data and how points become money.',
    body: `## Your city and your schools
You work only in the city (or cities) assigned to you. Bigger cities have a few VINC partners; each school belongs to the partner who opens it, and nobody else can log visits or deals there. Don't approach a school another partner already works. If a school outside your city contacts you, pass it to the admin.

## Honest logging
Every visit you log must be real: a real school, a real person, real feedback. Fake or copied visits are removed, their points are cancelled, and it ends your engagement.

## Pricing and promises
Quote only the prices and offers VINC has approved. Never promise discounts, free items or results that are not in writing from VINC.

## Client data
School contacts you collect belong to VINC. Keep them in the portal, don't share them, and don't use them for anything else, during or after your engagement.

## Points and payouts
- 1 point = ₹1 (the admin may change this; the current rate is always on your Wallet page).
- Points for visits arrive straight away. Points for a deal arrive when the admin confirms the school has signed.
- Request your encashment once a month. You need verified KYC (PAN, bank account and an ID proof) first.
- TDS is deducted as required by law and shown on your payslip.

## Leaving
Tell us through **Profile → Exit**: hand over your open schools, sign the exit declaration, and your approved points are settled in your final payout.`,
    questions: [
      ['A school from a neighbouring district calls you. What do you do?', ['Visit it quickly before anyone else', 'Pass it to the admin', 'Log it under a school in your district', 'Ignore it'], 1],
      ['What happens to fake visits?', ['Nothing', 'They earn double points', 'They are removed, points are cancelled, and it ends your engagement', 'They are moved to next month'], 2],
      ['What do you need before your first encashment?', ['Nothing', 'Verified KYC: PAN, bank account and an ID proof', 'A recommendation letter', '100 visits'], 1],
    ],
  },
];

function seedBase() {
  db.tx(() => {
    if (!db.prepare('SELECT 1 FROM districts LIMIT 1').get()) {
      const ins = db.prepare('INSERT INTO districts (name, state, tier) VALUES (?, ?, ?)');
      for (const [n, s, t] of DISTRICTS) ins.run(n, s, t);
    }
    if (!db.prepare('SELECT 1 FROM visit_types LIMIT 1').get()) {
      const ins = db.prepare('INSERT INTO visit_types (key, label, points, sort) VALUES (?,?,?,?)');
      for (const v of VISIT_TYPES) ins.run(...v);
    }
    if (!db.prepare('SELECT 1 FROM products LIMIT 1').get()) {
      const ins = db.prepare('INSERT INTO products (name, short, description, price_note, points_mode, points_value, unit_label, sort) VALUES (@name,@short,@description,@price_note,@points_mode,@points_value,@unit_label,@sort)');
      for (const p of PRODUCTS) ins.run(p);
    }
    if (!db.prepare('SELECT 1 FROM modules LIMIT 1').get()) {
      const insM = db.prepare("INSERT INTO modules (title, summary, category, kind, body, minutes, required, sort) VALUES (?,?,?,'article',?,?,1,?)");
      const insQ = db.prepare('INSERT INTO questions (module_id, prompt, options, answer, sort) VALUES (?,?,?,?,?)');
      for (const m of MODULES) {
        const { lastInsertRowid: id } = insM.run(m.title, m.summary, m.category, m.body, m.minutes, m.sort);
        m.questions.forEach(([q, opts, a], i) => insQ.run(id, q, JSON.stringify(opts), a, i));
      }
    }
  });
}

module.exports = { seedBase };
