import type { Metadata } from 'next'
import Link from 'next/link'
import Image from 'next/image'
import { Button, LandingTheme } from '../components/landing/primitives'
import { avatarPath, leadEvents, pipelineStages } from './landing-data'
import {
  ArrowDown,
  ArrowRight,
  AudioLines,
  Bell,
  CheckCheck,
  Send,
  CalendarDays,
  Check,
  ChevronDown,
  CirclePlus,
  FileSpreadsheet,
  GitBranch,
  Inbox,
  Layers3,
  MessageCircle,
  Play,
  UsersRound,
} from 'lucide-react'
import { MobileMenu, Preview, SourceMark, Workflow } from './landing-preview'
import { LandingStories } from '../components/landing/landing-stories'
import { LandingSmoothScroll } from '../components/landing/smooth-scroll'
import { LeadWheel } from './lead-wheel'
import { BentoStory } from './bento-stories'
import s from './landing.module.css'

export const metadata: Metadata = {
  title: 'Movictel CRM | Lead management and follow-ups',
  description:
    'Bring enquiries, lead owners and follow-ups into one sales workspace with Movictel CRM.',
}

const links = [
  ['Features', '#features'],
  ['How it works', '#workflow'],
  ['Integrations', '#integrations'],
  ['FAQ', '#faq'],
]

const questions = [
  {
    title: 'Getting started',
    items: [
      [
        'Can I try the CRM before signing in?',
        'Yes. Open the interactive demo to try leads, follow-ups and a sample inbox. Demo edits are stored in your browser.',
      ],
      [
        'How do I bring in my spreadsheet leads?',
        'A CRM admin connects a Google Sheet and chooses the workspace where its leads should sync. You can also add a lead manually.',
      ],
    ],
  },
  {
    title: 'Working with leads',
    items: [
      [
        'Can my team assign leads and track follow-ups?',
        'Yes. Assign a lead to a team member, record notes, update its pipeline stage and schedule the next action.',
      ],
      [
        'Where do WhatsApp conversations appear?',
        'When WhatsApp is connected for a workspace, conversations appear in its Inbox. You can try a sample conversation in the demo.',
      ],
    ],
  },
  {
    title: 'Workspace access',
    items: [
      [
        'Can clients access their own leads?',
        'Yes. CRM admins create client accounts and grant access to specific workspaces.',
      ],
    ],
  },
]

function Brand() {
  return (
    <Link href="/" className={s.brand}>
      <span>
        <AudioLines size={20} />
      </span>{' '}
      Movictel <small>CRM</small>
    </Link>
  )
}

function DemoLink() {
  return (
    <Button href="/workspace?demo=1">
      <Play size={15} aria-hidden="true" />
      Open interactive demo
    </Button>
  )
}

export default function Home() {
  return (
    <LandingTheme className={s.landing}>
      <LandingSmoothScroll />
      <header className={s.header} data-landing-nav>
        <div className={s.navInner}>
          <Brand />
          <nav className={s.navigation} aria-label="Main navigation">
            {links.map(([label, href]) => (
              <a key={href} href={href}>
                {label}
              </a>
            ))}
          </nav>
          <div className={s.headerActions}>
            <Link href="/account">Log in</Link>
            <Button href="/workspace?demo=1" trailingIcon={<ArrowRight size={15} />}>
              Try demo
            </Button>
          </div>
          <MobileMenu links={links} />
        </div>
      </header>
      <main>
        <LandingStories />
        <section className={s.hero} aria-labelledby="intro">
          <div className={s.heroCopy}>
            <div className={s.heroLabel}>
              <span /> Lead management for sales teams
            </div>
            <h1 id="intro">
              Every lead in view.
              <br />
              Every next step clear.
            </h1>
            <p>
              Bring enquiries, owners, and follow-ups into one workspace so your team knows who to
              contact next.
            </p>
            <div className={s.actions}>
              <DemoLink />
              <Button
                variant="secondary-grey"
                href="#workflow"
                trailingIcon={<ArrowDown size={16} />}
              >
                See how it works
              </Button>
            </div>
          </div>
          <Preview />
        </section>

        <section data-landing-story className={s.section} aria-labelledby="events">
          <div className={s.splitIntro}>
            <h2 id="events">
              A day in your
              <br />
              lead queue.
            </h2>
            <p>
              From a new form submission to the reply that comes in after a call, keep the next
              action and the conversation in view.
            </p>
          </div>
          <LeadWheel>
            {leadEvents.map((event) => (
              <article key={event.name} className={s.event}>
                <div>
                  <span>
                    <SourceMark
                      index={[
                        'Google Sheets',
                        'Facebook Lead Ads',
                        'Manual entry',
                        'WhatsApp inbox',
                      ].indexOf(event.title)}
                    />
                    {event.title}
                  </span>
                  <time>{event.time}</time>
                </div>
                <div className={s.eventMessage}>
                  <strong className={s.eventPerson}>
                    <Image
                      data-wheel-avatar
                      className={s.avatar}
                      src={avatarPath(event.photo)}
                      alt=""
                      width={29}
                      height={29}
                      unoptimized
                    />
                    {event.name}
                  </strong>
                  <p data-wheel-bubble>{event.message}</p>
                  <small>{event.detail}</small>
                </div>
                <div className={s.wheelStatus}>
                  <span className={s.tag} data-baseline data-tone={event.tone}>
                    <i />
                    {event.status}
                  </span>
                  {(event.title === 'WhatsApp inbox'
                    ? ['Typing…', 'Reply received']
                    : ['New lead', 'Owner assigned', 'Follow-up scheduled']
                  ).map((status, index) => (
                    <span
                      data-wheel-beat
                      className={s.tag}
                      key={status}
                      data-tone={index ? 'green' : 'blue'}
                      aria-hidden="true"
                    >
                      {status === 'Typing…' ? (
                        <span className={s.typing}>
                          <i />
                          <i />
                          <i />
                        </span>
                      ) : index === 2 ? (
                        <Check data-wheel-check size={12} />
                      ) : (
                        <i />
                      )}
                      {status}
                    </span>
                  ))}
                </div>
              </article>
            ))}
          </LeadWheel>
        </section>

        <section data-landing-story className={s.section} id="features">
          <div className={s.center}>
            <h2>Make the next move visible.</h2>
            <p>Keep intake, ownership, conversations and pipeline stages close enough to act on.</p>
          </div>
          <div className={s.features}>
            <BentoStory kind="capture">
              <div className={s.featureArt}>
                <div className={s.miniList}>
                  {['Google Sheets', 'Facebook Lead Ads', 'Manual entry'].map((text, index) => (
                    <div key={text} data-beat="sync-row">
                      <SourceMark index={index} />
                      <strong>{text}</strong>
                      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
                        <circle cx="11" cy="11" r="8" fill="none" stroke="#dce9e1" />
                        <circle
                          data-sync-spinner
                          cx="11"
                          cy="11"
                          r="8"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeDasharray="11 40"
                        />
                        <circle
                          data-sync-ring
                          cx="11"
                          cy="11"
                          r="8"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          transform="rotate(-90 11 11)"
                        />
                        <circle data-sync-complete cx="11" cy="11" r="8" fill="currentColor" />
                        <path
                          data-sync-check
                          d="m7.5 11 2.5 2.5 4.5-5"
                          fill="none"
                          stroke="white"
                          strokeWidth="1.6"
                        />
                      </svg>
                    </div>
                  ))}
                  <div className={s.bentoResult}>
                    <span className={s.tag} data-tone="green" data-beat="result">
                      3 new enquiries
                    </span>
                    <span className={s.tag}>Leads</span>
                    <i className={s.storyToken} data-beat="token" aria-hidden="true" />
                  </div>
                </div>
              </div>
              <div className={s.featureCopy}>
                <h3>Capture enquiries</h3>
                <p>Sync leads from connected sources or add an enquiry yourself.</p>
              </div>
            </BentoStory>
            <BentoStory kind="reminder">
              <div className={s.featureArt}>
                <div className={s.reminder}>
                  <small>
                    <CalendarDays size={15} /> Upcoming follow-up
                  </small>
                  <strong>Call Kabir Singhania</strong>
                  <div className={s.timeRoll}>
                    <span data-beat="old-time" className={s.tag} aria-hidden="true">
                      Today, 4:00 PM
                    </span>
                    <span data-beat="new-time" className={s.tag}>
                      Tomorrow, 10:30 AM
                    </span>
                  </div>
                  <div data-beat="owner" className={s.storyOwner}>
                    <Image
                      className={s.avatar}
                      src={avatarPath(9)}
                      alt=""
                      width={23}
                      height={23}
                      unoptimized
                    />
                    <small>Owner · Priya Shah</small>
                    <Bell data-beat="bell" size={14} aria-hidden="true" />
                  </div>
                  <div className={s.calendarStrip} aria-label="Seven-day calendar">
                    {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, index) => (
                      <span key={index}>{day}</span>
                    ))}
                    <i data-beat="day-dot" aria-hidden="true" />
                    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                      <circle
                        data-reminder-ring
                        cx="10"
                        cy="10"
                        r="8"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        transform="rotate(-90 10 10)"
                      />
                    </svg>
                  </div>
                  <span data-beat="result" className={s.tag} data-tone="green">
                    Reminder set
                  </span>
                </div>
              </div>
              <div className={s.featureCopy}>
                <h3>Keep follow-ups in sight</h3>
                <p>Give each lead an owner and schedule the next action.</p>
              </div>
            </BentoStory>
            <BentoStory kind="reply">
              <div className={s.featureArt}>
                <div className={s.thread}>
                  <small>
                    <SourceMark index={3} /> Sample WhatsApp conversation
                  </small>
                  <span data-beat="typing" className={s.typing} aria-hidden="true">
                    <i data-beat="typing-dot" />
                    <i data-beat="typing-dot" />
                    <i data-beat="typing-dot" />
                  </span>
                  <span data-beat="incoming">Is Thursday still available?</span>
                  <small data-beat="context">Meera Desai · Follow-up Thursday · Pune</small>
                  <div data-beat="composer" className={s.composer} aria-hidden="true">
                    <span data-beat="draft">Yes, I’ll follow up with the details.</span>
                    <Send size={13} />
                  </div>
                  <span data-beat="sent">
                    Yes, I’ll follow up with the details.
                    <span className={s.receipts} aria-hidden="true">
                      <Check data-beat="tick" size={13} />
                      <CheckCheck data-beat="double-tick" size={13} />
                      <CheckCheck data-beat="read-tick" size={13} />
                    </span>
                  </span>
                </div>
              </div>
              <div className={s.featureCopy}>
                <h3>Pick up the conversation</h3>
                <p>Open the WhatsApp Inbox and see the context before replying.</p>
              </div>
            </BentoStory>
            <BentoStory kind="pipeline">
              <div className={s.featureArt}>
                <div className={s.pipeline}>
                  <small>Sample pipeline</small>
                  <strong>
                    <b data-beat="total">
                      {pipelineStages.reduce((total, stage) => total + stage.count, 0)}
                    </b>{' '}
                    <span>leads</span>
                  </strong>
                  <div aria-hidden="true">
                    {pipelineStages.map((stage) => (
                      <i data-beat="segment" key={stage.label} style={{ flexGrow: stage.count }} />
                    ))}
                    <i className={s.storyToken} data-beat="token" />
                    <i data-beat="burst" />
                  </div>
                  <small>
                    {pipelineStages.map((stage, index) => (
                      <span key={stage.label}>
                        {index ? ' · ' : ''}
                        {stage.label}{' '}
                        <b
                          data-beat={
                            index === 0 ? 'new-count' : index === 3 ? 'converted-count' : undefined
                          }
                        >
                          {stage.count}
                        </b>
                      </span>
                    ))}
                  </small>
                </div>
              </div>
              <div className={s.featureCopy}>
                <h3>See how leads move</h3>
                <p>Update sales stages and use analytics to see where leads come from.</p>
              </div>
            </BentoStory>
          </div>
        </section>

        <section data-landing-story className={s.section} id="workflow">
          <div className={s.center}>
            <h2>Follow one enquiry.</h2>
            <p>Step through capture, assignment and follow-up with a sample lead.</p>
          </div>
          <Workflow />
        </section>

        <section data-landing-story className={s.section} id="integrations">
          <div className={s.system}>
            <div>
              <h2>One workspace from intake to action.</h2>
              <p>
                Connect lead sources, keep conversations close, and choose who can access each
                client workspace.
              </p>
            </div>
            <div
              className={s.diagram}
              data-story-panel

              aria-label="Sources flow into the lead workspace, then into an owner’s follow-up queue"
              role="img"
            >
              <span>
                <FileSpreadsheet /> Lead sources
              </span>
              <ArrowDown data-story-line />
              <span>
                <Layers3 /> Lead workspace
              </span>
              <ArrowDown data-story-line />
              <span>
                <CalendarDays /> Next action due
              </span>
            </div>
          </div>
          <div className={s.capabilities}>
            {(
              [
                [FileSpreadsheet, 'Lead sources', 'Sheets, Meta and manual entry'],
                [UsersRound, 'Ownership', 'An owner for each lead'],
                [Inbox, 'Activity', 'Notes and inbox conversations'],
                [GitBranch, 'Pipeline', 'Stages and lead analytics'],
              ] as const
            ).map(([Glyph, title, copy]) => {
              return (
                <article data-story-panel key={title}>
                  <span>
                    <Glyph size={24} />
                  </span>
                  <h3>{title}</h3>
                  <p>{copy}</p>
                </article>
              )
            })}
          </div>
        </section>

        <section data-landing-story className={s.section} aria-label="CRM use cases">
          <div className={s.useCases}>
            <article data-story-panel>
              <UsersRound />
              <h2>For teams that share the follow-up.</h2>
              <p>
                Route new enquiries to the right teammate and keep notes and next actions with the
                lead.
              </p>
            </article>
            <article data-story-panel>
              <Layers3 />
              <h3>Agencies managing client workspaces</h3>
              <p>Connect each client’s sheet and grant access to their workspace.</p>
            </article>
            <article data-story-panel>
              <CirclePlus />
              <h3>Teams combining lead sources</h3>
              <p>
                Bring spreadsheet leads, ad enquiries and manually added contacts into the same
                pipeline.
              </p>
            </article>
          </div>
        </section>

        <section data-landing-story className={s.section} id="demo">
          <div data-story-panel className={s.demo}>
            <div>
              <h2>Try the workspace.</h2>
              <p>Add a lead, schedule a follow-up, or reply in a sample WhatsApp conversation.</p>
            </div>
            <DemoLink />
          </div>
        </section>

        <section data-landing-story className={s.faq} id="faq">
          <div className={s.splitIntro}>
            <h2>Frequently asked questions.</h2>
            <div className={s.faqMotif} aria-hidden="true">
              <MessageCircle />
              <Check />
            </div>
          </div>
          {questions.map((group, index) => (
            <div data-story-panel className={s.questionGroup} key={group.title}>
              <h3>{group.title}</h3>
              {group.items.map(([question, answer], row) => (
                <details key={question} name="crm-faq" open={index === 0 && row === 0}>
                  <summary>
                    {question}
                    <ChevronDown size={17} />
                  </summary>
                  <p>{answer}</p>
                </details>
              ))}
            </div>
          ))}
        </section>

        <section data-landing-story className={s.closing}>
          <span data-closing-mark>
            <AudioLines size={30} />
          </span>
          <h2>Give every enquiry a next step.</h2>
          <p data-story-intro>See how the workspace feels with a queue of sample leads.</p>
          <div className={s.actions}>
            <DemoLink />
            <Button variant="secondary-grey" href="/account">
              Log in
            </Button>
          </div>
        </section>
      </main>
      <footer className={s.footer}>
        <div>
          <Brand />
          <p>Lead management by Movictel.</p>
        </div>
        <div>
          <strong>Product</strong>
          {links.slice(0, 3).map(([label, href]) => (
            <a key={href} href={href}>
              {label}
            </a>
          ))}
        </div>
        <div>
          <strong>Workspace</strong>
          <Link href="/account">Log in</Link>
          <Link href="/workspace?demo=1">Interactive demo</Link>
        </div>
        <div>
          <strong>Help</strong>
          <a href="#faq">Frequently asked questions</a>
        </div>
      </footer>
    </LandingTheme>
  )
}
