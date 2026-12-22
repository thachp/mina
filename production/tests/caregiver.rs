use chrono::{Duration, TimeZone, Utc};
use mina_production_core::{CaregiverStore, Certainty, Diaper, Error, Event};
use sqlx::PgPool;
use uuid::Uuid;

#[sqlx::test(migrator = "mina_production_core::MIGRATOR")]
async fn enforces_scope_across_records_retries_and_revocation(pool: PgPool) -> Result<(), Error> {
    let store = CaregiverStore::new(pool);
    let issuer = "https://issuer.example.test";
    let owner = store
        .bind_verified_identity(issuer, "synthetic-owner")
        .await?;
    let caregiver = store
        .bind_verified_identity(issuer, "synthetic-caregiver")
        .await?;
    let outsider = store
        .bind_verified_identity("https://another-issuer.example.test", "synthetic-caregiver")
        .await?;
    assert_eq!(
        caregiver,
        store
            .bind_verified_identity(issuer, "synthetic-caregiver")
            .await?
    );
    assert_ne!(caregiver, outsider);
    let profile = store.create_profile(owner, "Synthetic profile").await?;
    let other = store
        .create_profile(outsider, "Separate synthetic profile")
        .await?;
    let t = Utc.with_ymd_and_hms(2025, 11, 30, 9, 0, 0).unwrap();
    let from = t - Duration::minutes(1);
    let to = t + Duration::minutes(1);
    let feed = Event::Feeding {
        offered_ml: Some(90),
        consumed_ml: Some(50),
        certainty: Certainty::Measured,
    };
    let diaper = Event::Diaper { state: Diaper::Wet };
    let key = Uuid::new_v4();

    assert!(matches!(
        store
            .query_events(caregiver, profile, from, to, None, 10)
            .await,
        Err(Error::Denied)
    ));
    store.grant_caregiver(owner, profile, caregiver).await?;
    assert!(matches!(
        store.grant_caregiver(caregiver, profile, outsider).await,
        Err(Error::Denied)
    ));
    assert!(matches!(
        store
            .query_events(caregiver, other, from, to, None, 10)
            .await,
        Err(Error::Denied)
    ));
    assert!(matches!(
        store
            .log_event(outsider, profile, key, t, feed.clone())
            .await,
        Err(Error::Denied)
    ));

    let (a, b) = tokio::join!(
        store.log_event(caregiver, profile, key, t, feed.clone()),
        store.log_event(caregiver, profile, key, t, feed.clone())
    );
    assert_eq!(a?, b?);
    assert!(matches!(
        store
            .log_event(caregiver, profile, key, t, diaper.clone())
            .await,
        Err(Error::Conflict)
    ));
    store
        .log_event(caregiver, profile, Uuid::new_v4(), t, diaper.clone())
        .await?;
    store
        .log_event(outsider, other, key, t, diaper.clone())
        .await?;
    let first = store
        .query_events(owner, profile, from, to, None, 1)
        .await?;
    assert_eq!(first.events.len(), 1);
    let second = store
        .query_events(owner, profile, from, to, first.next, 1)
        .await?;
    assert_eq!(second.events.len(), 1);
    assert_ne!(first.events[0].id, second.events[0].id);
    assert!(second.next.is_none());
    assert!(
        [&first.events[0], &second.events[0]]
            .iter()
            .any(|e| e.event == feed)
    );
    assert!(matches!(
        store
            .log_event(
                owner,
                profile,
                Uuid::new_v4(),
                t,
                Event::Feeding {
                    offered_ml: Some(30),
                    consumed_ml: Some(31),
                    certainty: Certainty::Estimated
                }
            )
            .await,
        Err(Error::Invalid(_))
    ));

    assert!(matches!(
        store.revoke_caregiver(caregiver, profile, owner).await,
        Err(Error::Denied)
    ));
    store.revoke_caregiver(owner, profile, caregiver).await?;
    assert!(matches!(
        store
            .query_events(caregiver, profile, from, to, None, 10)
            .await,
        Err(Error::Denied)
    ));
    assert!(matches!(
        store.log_event(caregiver, profile, key, t, diaper).await,
        Err(Error::Denied)
    ));
    assert_eq!(
        store
            .query_events(owner, profile, from, to, None, 10)
            .await?
            .events
            .len(),
        2
    );
    Ok(())
}
