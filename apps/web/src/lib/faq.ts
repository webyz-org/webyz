/** Shared by the landing page FAQ and /pricing. Every answer maps to real behaviour. */
export const FAQ = [
  {
    q: "What counts as an event?",
    a: "Every pageview, plus every custom event you send. Bot traffic is filtered before it is counted, and traffic from localhost is never billed, so you are not charged for crawlers or for your own development.",
  },
  {
    q: "What happens if I go over my plan?",
    a: "On a subscription the extra events are billed per thousand and your data keeps flowing, up to a monthly spending cap that you set. If you reach the cap, tracking pauses and we tell you, rather than billing past it. During the trial and on the one-payment Founder plan there is no card to bill, so tracking pauses at the allowance until the next month starts; we email you at 80, 90 and 100 percent.",
  },
  {
    q: "What happens when the trial ends?",
    a: "The trial is 30 days with every feature and no card. If you have not chosen a plan when it ends, your sites stop collecting new data. Nothing is deleted then: your dashboards stay readable and exportable for 30 days, and your sites and their data are deleted 60 days after the trial ended. We email you before each step, and choosing a plan at any point resumes collection with your history in place.",
  },
  {
    q: "Is there a free plan?",
    a: "Not on the hosted service. There is a 30 day trial, plans from $9 a month, and a one-payment plan while its seats last. Webyz is also open source, so running it on your own server costs you only the server.",
  },
  {
    q: "What does the lifetime plan actually mean?",
    a: "You pay once and keep the Founder plan for as long as the hosted service runs, on the limits shown, including features added later. It is limited to 100 seats and the price rises as they sell; the counter on this page is the real one. It has a monthly event allowance and pauses when a month goes over it, because there is no card on file to bill. You can ask for a full refund within 30 days, export your data at any time, and self-host if you ever want to leave.",
  },
  {
    q: "Do I need a cookie banner?",
    a: "That depends on your jurisdiction and how you configure the script, so treat this as information rather than legal advice. The Webyz script sets no cookies and stores nothing in your visitors' browsers; the one exception is a flag saved for a visitor who chooses to opt out. It respects Do Not Track by default and offers that visitor opt-out.",
  },
  {
    q: "Does Webyz store IP addresses?",
    a: "No. The IP is used once, at ingest, to look up country, region and city, and is not written to the analytics database.",
  },
  {
    q: "Can I self-host instead?",
    a: "Yes. The stack is Postgres, ClickHouse and Redis. Run it on your own servers and none of your traffic data leaves them.",
  },
  {
    q: "Can I cancel whenever?",
    a: "Yes, from the billing page, with no notice period. You keep your plan until the end of the period you have paid for. After that the account has no plan: collection stops, your dashboards stay readable for 30 days, and your data is deleted 60 days after the plan ended unless you choose a plan again.",
  },
];
