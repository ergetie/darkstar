## ADDED Requirements

### Requirement: Dashboard bento has three equally tall columns placed by available devices
On large screens the bento SHALL have three columns of equal height, the outer two equally wide and the middle one wider (0.85 : 1.3 : 0.85): Grid & Financial on the left; Power Flow, then Load Balancer when the load balancer is available (enabled and not `disabled`), in the middle; Battery & Strategy, then EV when an EV charger is configured and the load balancer is available, on the right. The bento SHALL NOT contain a Resources or a Smart Advisor card.

#### Scenario: All devices present
- **WHEN** the load balancer is available and an EV charger is configured
- **THEN** the columns hold Grid & Financial; Power Flow over Load Balancer; Battery & Strategy over EV

#### Scenario: No load balancer
- **WHEN** the load balancer is disabled or unconfigured
- **THEN** no Load Balancer card is shown and the EV card sits under Power Flow

#### Scenario: No EV charger
- **WHEN** no EV charger is configured
- **THEN** no EV card is shown and the Battery & Strategy card fills the right column

#### Scenario: Columns are equally tall
- **WHEN** the three columns have different content heights
- **THEN** all three are as tall as the tallest, and the growing cards absorb the difference

#### Scenario: Cards collapse to one column on small screens
- **WHEN** the viewport is below the lg breakpoint
- **THEN** the cards stack in the order Power Flow, Grid & Financial, Battery & Strategy, Load Balancer, EV

#### Scenario: No Resources or Smart Advisor card
- **WHEN** a user views the dashboard
- **THEN** no Resources card and no Smart Advisor card is shown and no advice request is made by the page

#### Scenario: Growing cards
- **WHEN** a column has spare height
- **THEN** Grid & Financial, Load Balancer, Battery & Strategy and the EV card (when it sits under Power Flow) grow to fill it
- **AND** Power Flow keeps the height its width gives it

### Requirement: Dashboard cards share one card language
Every dashboard card (Schedule chart, Grid & Financial, Power Flow, Load Balancer, Battery & Strategy, EV) SHALL use the same header: a small icon tile, a tracked uppercase title and state chips or controls on the right, at a common minimum height. Content groups SHALL be hairline frames with corner brackets (`CornerFrame`) and footers SHALL be pinned to the bottom of the card with a hairline top border.

#### Scenario: Matching headers
- **WHEN** two cards are side by side
- **THEN** their headers have the same height, icon tile and title style

#### Scenario: Accent text in light mode
- **WHEN** accent-coloured text is shown on the light surface
- **THEN** it uses the dark amber `accent-ink` and is readable

## REMOVED Requirements

### Requirement: Bento grid uses three columns with Battery & Strategy spanning two rows
**Reason**: The bento is now three equally tall columns of independent cards (Power Flow and Load Balancer separate, no Resources card).

**Migration**: See "Dashboard bento has three equally tall columns placed by available devices".
