//! Portable caregiver-data core. No network listener, auth-provider credentials, or public routes.
use chrono::{DateTime, Duration, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

pub mod gateway;
use sqlx::{PgPool, Postgres, Transaction, types::Json};
use uuid::Uuid;

pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!();

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("Access denied")]
    Denied,
    #[error("Invalid input: {0}")]
    Invalid(&'static str),
    #[error("That logging key already belongs to a different event")]
    Conflict,
    #[error("Database operation failed")]
    Database(#[from] sqlx::Error),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AccountId(Uuid);

#[derive(Clone)]
pub struct CaregiverStore(PgPool);

#[derive(Clone, Copy, Debug, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Certainty {
    Measured,
    Estimated,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Diaper {
    Wet,
    Soiled,
    Both,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MassUnit {
    Kg,
    Lb,
    Oz,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Event {
    Feeding {
        offered_ml: Option<u32>,
        consumed_ml: Option<u32>,
        certainty: Certainty,
    },
    Diaper {
        state: Diaper,
    },
    Sleep {
        ended_at: Option<DateTime<Utc>>,
    },
    Weight {
        value: f64,
        unit: MassUnit,
    },
    Observation {
        note: String,
    },
}

impl Event {
    fn validate(&self, occurred_at: DateTime<Utc>) -> Result<(), Error> {
        match self {
            Self::Feeding {
                offered_ml,
                consumed_ml,
                certainty,
            } => {
                if offered_ml
                    .iter()
                    .chain(consumed_ml.iter())
                    .any(|x| !(1..=10_000).contains(x))
                    || (consumed_ml.is_none() != (*certainty == Certainty::Unknown))
                    || matches!((offered_ml, consumed_ml), (Some(offered), Some(consumed)) if consumed > offered)
                {
                    return Err(Error::Invalid(
                        "Check offered, consumed, and estimate fields",
                    ));
                }
            }
            Self::Sleep {
                ended_at: Some(end),
            } if *end <= occurred_at => {
                return Err(Error::Invalid("Sleep end must follow the start"));
            }
            Self::Weight { value, .. } if !value.is_finite() || *value <= 0.0 || *value > 500.0 => {
                return Err(Error::Invalid("Weight must be positive and within range"));
            }
            Self::Observation { note } if note.trim().is_empty() || note.chars().count() > 500 => {
                return Err(Error::Invalid(
                    "Observation must be between 1 and 500 characters",
                ));
            }
            _ => {}
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LoggedEvent {
    pub id: Uuid,
    pub occurred_at: DateTime<Utc>,
    pub recorded_at: DateTime<Utc>,
    pub recorded_by: Uuid,
    pub event: Event,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema)]
pub struct Cursor {
    pub occurred_at: DateTime<Utc>,
    pub id: Uuid,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Profile {
    pub id: Uuid,
    pub label: String,
    pub role: String,
}

#[derive(Debug, Serialize)]
pub struct EventPage {
    pub events: Vec<LoggedEvent>,
    pub next: Option<Cursor>,
}

type Entry = (Uuid, DateTime<Utc>, DateTime<Utc>, Uuid, Json<Event>);

fn deserialize_entry(
    (id, occurred_at, recorded_at, recorded_by, Json(event)): Entry,
) -> LoggedEvent {
    LoggedEvent {
        id,
        occurred_at,
        recorded_at,
        recorded_by,
        event,
    }
}

impl CaregiverStore {
    pub fn new(pool: PgPool) -> Self {
        Self(pool)
    }

    /// Only the authentication adapter may call this, after issuer, audience and subject
    /// have been verified. Never pass identifiers taken from client-supplied input.
    /// Invite-only enrollment/recovery is the authentication adapter's responsibility.
    pub async fn bind_verified_identity(
        &self,
        issuer: &str,
        subject: &str,
    ) -> Result<AccountId, Error> {
        if issuer.trim().is_empty()
            || subject.trim().is_empty()
            || issuer.len() > 512
            || subject.len() > 512
        {
            return Err(Error::Invalid("Invalid verified identity"));
        }
        let id: Uuid = sqlx::query_scalar(
            "INSERT INTO caregiver_account (id, issuer, subject) VALUES ($1,$2,$3)
             ON CONFLICT (issuer,subject) DO UPDATE SET subject=EXCLUDED.subject RETURNING id",
        )
        .bind(Uuid::new_v4())
        .bind(issuer)
        .bind(subject)
        .fetch_one(&self.0)
        .await?;
        Ok(AccountId(id))
    }

    /// Resolve an already enrolled identity; an access token cannot provision an account.
    pub async fn find_verified_identity(
        &self,
        issuer: &str,
        subject: &str,
    ) -> Result<Option<AccountId>, Error> {
        Ok(sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM caregiver_account WHERE issuer=$1 AND subject=$2",
        )
        .bind(issuer)
        .bind(subject)
        .fetch_optional(&self.0)
        .await?
        .map(AccountId))
    }

    pub async fn list_profiles(&self, actor: AccountId) -> Result<Vec<Profile>, Error> {
        Ok(sqlx::query_as(
            "SELECT p.id,p.label,m.role FROM child_profile p
           JOIN profile_membership m ON m.profile_id=p.id WHERE m.account_id=$1 ORDER BY p.id",
        )
        .bind(actor.0)
        .fetch_all(&self.0)
        .await?)
    }

    pub async fn create_profile(&self, owner: AccountId, label: &str) -> Result<Uuid, Error> {
        let label = label.trim();
        if !(1..=60).contains(&label.chars().count()) {
            return Err(Error::Invalid("Profile label is required"));
        }
        let mut tx = self.0.begin().await?;
        let profile = Uuid::new_v4();
        sqlx::query("INSERT INTO child_profile (id,label) VALUES ($1,$2)")
            .bind(profile)
            .bind(label)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "INSERT INTO profile_membership (profile_id,account_id,role) VALUES ($1,$2,'owner')",
        )
        .bind(profile)
        .bind(owner.0)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(profile)
    }

    /// Grant only after the owner confirms the verified target account.
    /// Do not expose this directly as a conversational tool.
    pub async fn grant_caregiver(
        &self,
        owner: AccountId,
        profile: Uuid,
        target: AccountId,
    ) -> Result<(), Error> {
        let mut tx = self.0.begin().await?;
        if Self::require_membership(&mut tx, owner, profile).await? != "owner" {
            return Err(Error::Denied);
        }
        sqlx::query("INSERT INTO profile_membership (profile_id,account_id,role) VALUES ($1,$2,'caregiver') ON CONFLICT DO NOTHING")
            .bind(profile).bind(target.0).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn revoke_caregiver(
        &self,
        owner: AccountId,
        profile: Uuid,
        target: AccountId,
    ) -> Result<(), Error> {
        let mut tx = self.0.begin().await?;
        if Self::require_membership(&mut tx, owner, profile).await? != "owner" {
            return Err(Error::Denied);
        }
        sqlx::query("DELETE FROM profile_membership WHERE profile_id=$1 AND account_id=$2 AND role='caregiver'")
            .bind(profile).bind(target.0).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(())
    }

    // Lock the membership row for the operation. A revocation and a currently authorized
    // read/write serialize on this row; requests after revocation commits are denied.
    async fn require_membership(
        tx: &mut Transaction<'_, Postgres>,
        actor: AccountId,
        profile: Uuid,
    ) -> Result<String, Error> {
        sqlx::query_scalar(
            "SELECT role FROM profile_membership WHERE profile_id=$1 AND account_id=$2 FOR SHARE",
        )
        .bind(profile)
        .bind(actor.0)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or(Error::Denied)
    }

    pub async fn log_event(
        &self,
        actor: AccountId,
        profile: Uuid,
        key: Uuid,
        occurred_at: DateTime<Utc>,
        event: Event,
    ) -> Result<LoggedEvent, Error> {
        let occurred_at = DateTime::from_timestamp_micros(occurred_at.timestamp_micros())
            .ok_or(Error::Invalid("Invalid occurrence time"))?;
        event.validate(occurred_at)?;
        let mut tx = self.0.begin().await?;
        Self::require_membership(&mut tx, actor, profile).await?;
        sqlx::query(
            "INSERT INTO caregiver_event (id,profile_id,actor_id,idempotency_key,occurred_at,event)
             VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (profile_id,actor_id,idempotency_key) DO NOTHING"
        ).bind(Uuid::new_v4()).bind(profile).bind(actor.0).bind(key).bind(occurred_at).bind(Json(&event))
            .execute(&mut *tx).await?;
        let stored = deserialize_entry(
            sqlx::query_as::<_, Entry>(
                "SELECT id,occurred_at,recorded_at,actor_id,event FROM caregiver_event
             WHERE profile_id=$1 AND actor_id=$2 AND idempotency_key=$3",
            )
            .bind(profile)
            .bind(actor.0)
            .bind(key)
            .fetch_one(&mut *tx)
            .await?,
        );
        if stored.occurred_at != occurred_at || stored.event != event {
            return Err(Error::Conflict);
        }
        tx.commit().await?;
        Ok(stored)
    }

    pub async fn query_events(
        &self,
        actor: AccountId,
        profile: Uuid,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
        cursor: Option<Cursor>,
        limit: u32,
    ) -> Result<EventPage, Error> {
        if from >= to || to - from > Duration::days(93) || !(1..=100).contains(&limit) {
            return Err(Error::Invalid(
                "Choose a date range of at most 93 days and a limit of 1–100",
            ));
        }
        if cursor.is_some_and(|c| c.occurred_at < from || c.occurred_at >= to) {
            return Err(Error::Invalid("Cursor is outside the date range"));
        }
        let mut tx = self.0.begin().await?;
        Self::require_membership(&mut tx, actor, profile).await?;
        let mut entries = sqlx::query_as::<_, Entry>(
            "SELECT id,occurred_at,recorded_at,actor_id,event FROM caregiver_event
             WHERE profile_id=$1 AND occurred_at >= $2 AND occurred_at < $3
               AND ($4::timestamptz IS NULL OR (occurred_at,id)>($4,$5::uuid))
             ORDER BY occurred_at,id LIMIT $6",
        )
        .bind(profile)
        .bind(from)
        .bind(to)
        .bind(cursor.map(|c| c.occurred_at))
        .bind(cursor.map(|c| c.id))
        .bind(i64::from(limit) + 1)
        .fetch_all(&mut *tx)
        .await?;
        let has_more = entries.len() > limit as usize;
        entries.truncate(limit as usize);
        let events: Vec<_> = entries.into_iter().map(deserialize_entry).collect();
        let next = events.last().filter(|_| has_more).map(|e| Cursor {
            occurred_at: e.occurred_at,
            id: e.id,
        });
        tx.commit().await?;
        Ok(EventPage { events, next })
    }
}
