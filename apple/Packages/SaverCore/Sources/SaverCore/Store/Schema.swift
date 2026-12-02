import Foundation
import GRDB

/// Local schema. Migrations are append-only: a later WP adds `v2`, it never edits `v1`.
///
/// - Tables are STRICT; ids, dates, decimals and JSON are TEXT (see `SaverRecord`).
/// - No foreign keys between synced tables: pulls and snapshots may deliver a child before its
///   parent, and the server already enforces ownership and references. The sync engine
///   validates references when it applies rows.
/// - No CHECK constraints on enumerations, so values added by a newer server still store.
enum Schema {
    static let currentVersion = "v2"

    static var migrator: DatabaseMigrator {
        var migrator = DatabaseMigrator()
        migrator.registerMigration("v1") { db in
            for sql in syncedTablesV1 + clientTablesV1 + searchV1 {
                try db.execute(sql: sql)
            }
        }
        migrator.registerMigration("v2") { db in
            for sql in syncTablesV2 { try db.execute(sql: sql) }
        }
        // WP-3.10: a name, not v3, so another WP's v3 does not collide with it.
        migrator.registerMigration("listing_fills") { db in
            for sql in ListingFill.schema { try db.execute(sql: sql) }
        }
        // WP-3.3: sites paused for 24 h after blocked or challenge.
        migrator.registerMigration("refresh_pauses") { db in
            for sql in RefreshPause.schema { try db.execute(sql: sql) }
        }
        // WP-6.1: the auction tracker (protocol 2).
        migrator.registerMigration("tracker") { db in
            for sql in trackerTables { try db.execute(sql: sql) }
        }
        // WP-7.1: research reports, the priority list, the profile, past purchases, item budgets.
        migrator.registerMigration("research") { db in
            for sql in researchTables { try db.execute(sql: sql) }
        }
        // WP-9.1: the pinned strip.
        migrator.registerMigration("pin_key") { db in
            try db.execute(sql: "ALTER TABLE items ADD COLUMN pin_key TEXT")
        }
        // WP-10.11: the house's brand color (`0022_bidwrangler_site.sql`). No full resync: the
        // server column is new, and a row pulled before this gets its color with its next change.
        migrator.registerMigration("house_color") { db in
            try db.execute(sql: "ALTER TABLE auction_details ADD COLUMN house_color TEXT")
        }
        return migrator
    }

    /// Columns every synced table has, minus `user_id`. `seq` is null until the server applies the row.
    private static let syncedColumns = """
        id TEXT PRIMARY KEY NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        field_versions TEXT NOT NULL DEFAULT '{}',
        seq INTEGER
        """

    private static func synced(_ table: String, _ columns: String, indexes: [String] = []) -> [String] {
        ["CREATE TABLE \(table) (\(syncedColumns),\n\(columns)) STRICT"]
            + indexes.map { "CREATE INDEX \(table)_\($0.replacingOccurrences(of: ", ", with: "_"))_idx ON \(table) (\($0))" }
    }

    private static let syncedTablesV1: [String] =
        synced("items", """
            type TEXT NOT NULL,
            title TEXT,
            body_md TEXT,
            source_url TEXT,
            source_title TEXT,
            source_domain TEXT,
            captured_by TEXT NOT NULL,
            dominant_color TEXT,
            favorite INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0,
            cover_asset_id TEXT,
            conflict INTEGER NOT NULL DEFAULT 0,
            purged_at TEXT
            """, indexes: ["created_at", "source_domain"])
        + synced("assets", """
            item_id TEXT NOT NULL,
            role TEXT NOT NULL,
            acquisition TEXT NOT NULL,
            source_image_url TEXT,
            mime TEXT NOT NULL,
            width INTEGER,
            height INTEGER,
            bytes INTEGER NOT NULL,
            sha256 TEXT NOT NULL,
            bucket TEXT NOT NULL,
            storage_path TEXT NOT NULL,
            state TEXT NOT NULL,
            origin_device_id TEXT,
            job_id TEXT
            """, indexes: ["item_id", "sha256"])
        + synced("collections", """
            name TEXT NOT NULL,
            parent_id TEXT,
            sort_key TEXT NOT NULL COLLATE BINARY
            """, indexes: ["parent_id"])
        + synced("item_collections", """
            item_id TEXT NOT NULL,
            collection_id TEXT NOT NULL,
            added_at TEXT NOT NULL
            """, indexes: ["item_id", "collection_id"])
        + synced("item_tags", """
            item_id TEXT NOT NULL,
            tag TEXT NOT NULL,
            tag_norm TEXT NOT NULL,
            source TEXT NOT NULL,
            rule_id TEXT,
            added_at TEXT NOT NULL
            """, indexes: ["item_id", "tag_norm"])
        + synced("tag_rules", """
            match_kind TEXT NOT NULL,
            match_value TEXT NOT NULL,
            tag TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1
            """)
        + synced("note_revisions", """
            item_id TEXT NOT NULL,
            parent_rev_id TEXT,
            resolves TEXT NOT NULL DEFAULT '[]',
            device_id TEXT NOT NULL,
            body_md TEXT NOT NULL
            """, indexes: ["item_id", "parent_rev_id"])
        + synced("item_links", """
            item_id TEXT NOT NULL,
            related_item_id TEXT,
            url TEXT,
            relation TEXT NOT NULL,
            note TEXT
            """, indexes: ["item_id", "related_item_id"])
        + synced("product_details", """
            site TEXT,
            listing_id TEXT,
            shop TEXT,
            price TEXT,
            currency TEXT,
            condition TEXT,
            variant TEXT,
            category TEXT,
            gallery TEXT,
            seen_price TEXT,
            seen_at TEXT,
            polish_state TEXT NOT NULL DEFAULT 'none',
            polish_params TEXT
            """)
        + synced("auction_details", """
            kind TEXT,
            house TEXT,
            auction_title TEXT,
            lot_number TEXT,
            parent_url TEXT,
            pickup_location TEXT,
            pickup_lat REAL,
            pickup_lng REAL,
            buyers_premium_pct TEXT,
            estimate_low TEXT,
            estimate_high TEXT,
            currency TEXT,
            observed_starts_at TEXT,
            observed_ends_at TEXT,
            observed_tz_assumed INTEGER,
            observed_current_bid TEXT,
            observed_starting_bid TEXT,
            observed_bid_count INTEGER,
            observed_status TEXT,
            observed_at TEXT,
            observed_by TEXT,
            user_overrides TEXT,
            refresh_enabled INTEGER NOT NULL DEFAULT 1,
            refresh_capability TEXT,
            refresh_state TEXT,
            last_checked_at TEXT,
            last_refreshed_at TEXT,
            last_check_error TEXT,
            last_refreshed_by TEXT,
            ends_at_changed_at TEXT,
            next_refresh_at TEXT,
            raw_snapshot TEXT
            """, indexes: ["observed_ends_at"])
        + synced("price_observations", """
            item_id TEXT NOT NULL,
            observed_at TEXT NOT NULL,
            amount TEXT NOT NULL,
            currency TEXT NOT NULL,
            kind TEXT NOT NULL,
            source TEXT,
            device_id TEXT
            """, indexes: ["item_id, observed_at"])
        + synced("reminders", """
            item_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            lead_seconds INTEGER,
            fire_at_requested TEXT,
            anchor TEXT,
            devices TEXT,
            fire_at TEXT,
            occurrence_rev INTEGER,
            dispatched_rev INTEGER
            """, indexes: ["item_id", "fire_at"])
        + synced("reminder_deliveries", """
            reminder_id TEXT NOT NULL,
            occurrence_rev INTEGER NOT NULL,
            device_id TEXT NOT NULL,
            channel TEXT NOT NULL,
            state TEXT NOT NULL,
            error TEXT
            """, indexes: ["reminder_id"])
        + synced("reading_content", """
            state TEXT NOT NULL,
            extracted_by TEXT,
            html_asset_id TEXT,
            word_count INTEGER,
            byline TEXT,
            error TEXT
            """)
        + synced("transcripts", """
            state TEXT NOT NULL,
            source TEXT,
            language TEXT,
            segments_asset_id TEXT,
            error TEXT
            """)
        + synced("devices", """
            platform TEXT NOT NULL,
            name TEXT,
            apns_token TEXT,
            apns_env TEXT,
            apns_topic TEXT,
            notifications TEXT NOT NULL DEFAULT 'unknown',
            protocol_version INTEGER,
            app_version TEXT,
            last_seen_at TEXT,
            last_pull_seq INTEGER
            """)
        + synced("user_settings", """
            home_label TEXT,
            home_lat REAL,
            home_lng REAL,
            default_collection_id TEXT,
            hover_save_sites TEXT,
            min_image_px INTEGER,
            reminder_default_lead_seconds INTEGER,
            reminder_default_devices TEXT,
            refresh_enabled INTEGER,
            server_refresh INTEGER
            """)
        + synced("reminder_schedule_state", """
            reminder_id TEXT NOT NULL,
            device_id TEXT NOT NULL,
            scheduled_rev INTEGER,
            presented_rev INTEGER,
            opened_rev INTEGER,
            scheduled_at TEXT,
            presented_at TEXT,
            opened_at TEXT
            """, indexes: ["reminder_id, device_id"])

    private static let trackerTables: [String] =
        ["ALTER TABLE auction_details ADD COLUMN pickup_text TEXT"]
        + synced("auctions", """
            site TEXT NOT NULL,
            url TEXT NOT NULL,
            site_auction_id TEXT,
            house TEXT,
            title TEXT,
            observed_starts_at TEXT,
            observed_ends_at TEXT,
            observed_tz_assumed INTEGER,
            pickup_text TEXT,
            pickup_at TEXT,
            pickup_location TEXT,
            pickup_lat REAL,
            pickup_lng REAL,
            lot_count INTEGER,
            last_pulled_at TEXT,
            last_pull_error TEXT,
            last_pulled_by TEXT,
            hidden INTEGER NOT NULL DEFAULT 0,
            state TEXT NOT NULL DEFAULT 'open',
            archived_at TEXT
            """, indexes: ["observed_ends_at"])
        + synced("auction_lots", """
            auction_id TEXT NOT NULL,
            lot_number TEXT NOT NULL,
            site_lot_id TEXT,
            url TEXT,
            title TEXT,
            description TEXT,
            image_urls TEXT,
            site_category TEXT,
            estimate_low TEXT,
            estimate_high TEXT,
            currency TEXT,
            observed_current_bid TEXT,
            observed_starting_bid TEXT,
            observed_bid_count INTEGER,
            observed_ends_at TEXT,
            observed_status TEXT,
            observed_at TEXT,
            final_bid TEXT,
            attributes TEXT,
            user_overrides TEXT,
            user_flags TEXT,
            item_id TEXT
            """, indexes: ["auction_id", "item_id"])
        + synced("item_attributes", """
            attributes TEXT,
            user_overrides TEXT
            """)
        + synced("assistant_calls", """
            mode TEXT NOT NULL,
            model TEXT NOT NULL,
            input_tokens INTEGER NOT NULL,
            output_tokens INTEGER NOT NULL,
            cost_usd TEXT NOT NULL,
            target_kind TEXT,
            target_id TEXT,
            at TEXT NOT NULL
            """, indexes: ["at"])

    private static let researchTables: [String] =
        ["ALTER TABLE items ADD COLUMN budget TEXT", "ALTER TABLE items ADD COLUMN budget_currency TEXT"]
        + synced("research_reports", """
            target_kind TEXT NOT NULL,
            item_id TEXT,
            lot_id TEXT,
            kind TEXT NOT NULL,
            effort TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'running',
            error TEXT,
            label TEXT,
            scores TEXT,
            summary TEXT,
            body_md TEXT,
            est_value_low TEXT,
            est_value_high TEXT,
            suggested_max_bid TEXT,
            currency TEXT,
            sources TEXT,
            model TEXT,
            input_tokens INTEGER,
            output_tokens INTEGER,
            cost_usd TEXT
            """, indexes: ["item_id", "lot_id"])
        + synced("plan_entries", """
            target_kind TEXT NOT NULL,
            item_id TEXT,
            lot_id TEXT,
            tier TEXT,
            sort_key TEXT COLLATE BINARY,
            min_bid TEXT,
            max_bid TEXT,
            currency TEXT,
            note TEXT,
            set_by TEXT NOT NULL DEFAULT 'user'
            """, indexes: ["item_id", "lot_id"])
        + synced("assistant_profile", """
            profile_md TEXT,
            memory_md TEXT,
            monthly_budget_usd TEXT NOT NULL DEFAULT '20'
            """)
        + synced("past_purchases", """
            title TEXT NOT NULL,
            category TEXT,
            house TEXT,
            price_paid TEXT,
            currency TEXT,
            bought_at TEXT,
            verdict TEXT NOT NULL DEFAULT 'neutral',
            note TEXT,
            item_id TEXT
            """)

    private static let clientTablesV1: [String] = [
        """
        CREATE TABLE store_owner (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            user_id TEXT NOT NULL,
            created_at TEXT NOT NULL
        ) STRICT
        """,
        """
        CREATE TABLE outbox (
            position INTEGER PRIMARY KEY AUTOINCREMENT,
            client_change_id TEXT NOT NULL UNIQUE,
            entity TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            op TEXT NOT NULL,
            fields TEXT NOT NULL DEFAULT '{}',
            versions TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            paused TEXT
        ) STRICT
        """,
        "CREATE INDEX outbox_entity_idx ON outbox (entity, entity_id)",
        """
        CREATE TABLE drafts (
            id TEXT PRIMARY KEY NOT NULL,
            kind TEXT NOT NULL,
            context TEXT,
            body TEXT,
            asset_refs TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        ) STRICT
        """,
        """
        CREATE TABLE download_queue (
            asset_id TEXT PRIMARY KEY NOT NULL,
            priority INTEGER NOT NULL,
            state TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            enqueued_at TEXT NOT NULL
        ) STRICT
        """,
        "CREATE INDEX download_queue_order_idx ON download_queue (state, priority, enqueued_at)",
        """
        CREATE TABLE local_asset_cache (
            asset_id TEXT PRIMARY KEY NOT NULL,
            path TEXT NOT NULL,
            bytes INTEGER NOT NULL,
            last_used_at TEXT NOT NULL
        ) STRICT
        """,
        "CREATE INDEX local_asset_cache_last_used_idx ON local_asset_cache (last_used_at)",
        """
        CREATE TABLE offline_pins (
            target_kind TEXT NOT NULL,
            target_id TEXT NOT NULL,
            pinned_at TEXT NOT NULL,
            PRIMARY KEY (target_kind, target_id)
        ) STRICT
        """,
        """
        CREATE TABLE shelf (
            item_id TEXT PRIMARY KEY NOT NULL,
            position INTEGER NOT NULL
        ) STRICT
        """,
        """
        CREATE TABLE refresh_schedule (
            item_id TEXT PRIMARY KEY NOT NULL,
            next_check_at TEXT NOT NULL
        ) STRICT
        """,
        "CREATE INDEX refresh_schedule_next_idx ON refresh_schedule (next_check_at)",
        """
        CREATE TABLE pending_notifications (
            identifier TEXT PRIMARY KEY NOT NULL,
            reminder_id TEXT NOT NULL,
            rev INTEGER NOT NULL
        ) STRICT
        """,
        "CREATE INDEX pending_notifications_reminder_idx ON pending_notifications (reminder_id)",
        """
        CREATE TABLE sync_state (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            cursor INTEGER NOT NULL DEFAULT 0,
            snapshot_seq INTEGER,
            snapshot_entity TEXT,
            snapshot_after_id TEXT,
            hlc_last TEXT,
            last_server_time TEXT,
            clock_skew_seconds INTEGER
        ) STRICT
        """,
        "INSERT INTO sync_state (id) VALUES (1)",
        """
        CREATE TABLE search_text (
            item_id TEXT PRIMARY KEY NOT NULL,
            article TEXT,
            transcript TEXT,
            updated_at TEXT NOT NULL
        ) STRICT
        """,
    ]

    // MARK: - v2: sync engine (WP-0.8c)

    /// - `sync_base`: the row as the server last sent it, so Discard can rebuild a row (`02` acks).
    /// - `sync_snapshot_seen`: ids delivered by the running full resync (`02` §5 step 4).
    /// - `sync_notices`: Needs attention entries without an outbox op (a dropped restore).
    /// - `upload_queue`: assets whose bytes this device still has to upload (`02` §8).
    /// - `sync_kept`: local rows of an item with pending work that a server purge removed, so
    ///   "Keep as new item" can still copy them (`02` acks).
    private static let syncTablesV2: [String] = [
        "ALTER TABLE outbox ADD COLUMN detail TEXT",
        "ALTER TABLE sync_state ADD COLUMN device_id TEXT",
        "ALTER TABLE sync_state ADD COLUMN registered INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE sync_state ADD COLUMN has_cursor INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE sync_state ADD COLUMN full_resyncs INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE sync_state ADD COLUMN stopped TEXT",
        "ALTER TABLE sync_state ADD COLUMN snapshot_limit INTEGER",
        """
        CREATE TABLE sync_base (
            entity TEXT NOT NULL,
            id TEXT NOT NULL,
            row TEXT NOT NULL,
            PRIMARY KEY (entity, id)
        ) STRICT
        """,
        """
        CREATE TABLE sync_snapshot_seen (
            entity TEXT NOT NULL,
            id TEXT NOT NULL,
            PRIMARY KEY (entity, id)
        ) STRICT
        """,
        """
        CREATE TABLE sync_notices (
            position INTEGER PRIMARY KEY AUTOINCREMENT,
            kind TEXT NOT NULL,
            entity TEXT,
            entity_id TEXT,
            detail TEXT,
            created_at TEXT NOT NULL
        ) STRICT
        """,
        """
        CREATE TABLE upload_queue (
            asset_id TEXT PRIMARY KEY NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            enqueued_at TEXT NOT NULL
        ) STRICT
        """,
        """
        CREATE TABLE sync_kept (
            entity TEXT NOT NULL,
            id TEXT NOT NULL,
            item_id TEXT NOT NULL,
            row TEXT NOT NULL,
            PRIMARY KEY (entity, id)
        ) STRICT
        """,
        "CREATE INDEX sync_kept_item_idx ON sync_kept (item_id)",
    ]

    // MARK: - Full-text search

    /// The FTS5 tokenizer required by WP-0.8a.
    static let tokenizer = "porter unicode61 remove_diacritics 2"

    /// SQL that rebuilds the `item_search` row of item `expr`. `search_docs.doc` is a stable
    /// integer key for the FTS rowid (an implicit `items.rowid` can change on VACUUM), and lookups
    /// by rowid keep each rebuild O(log n).
    private static func reindex(_ expr: String) -> String {
        """
        INSERT OR IGNORE INTO search_docs (item_id) VALUES (\(expr));
        DELETE FROM item_search WHERE rowid = (SELECT doc FROM search_docs WHERE item_id = \(expr));
        INSERT INTO item_search (rowid, title, notes, source, tags, article, transcript)
        SELECT d.doc, i.title, i.body_md,
            trim(coalesce(i.source_title, '') || ' ' || coalesce(i.source_domain, '') || ' ' || coalesce(i.source_url, '')),
            (SELECT group_concat(t.tag, ' ') FROM item_tags t WHERE t.item_id = \(expr) AND t.deleted_at IS NULL),
            s.article, s.transcript
        FROM search_docs d
        JOIN items i ON i.id = d.item_id
        LEFT JOIN search_text s ON s.item_id = d.item_id
        WHERE d.item_id = \(expr);
        """
    }

    private static func trigger(_ name: String, _ event: String, _ body: String) -> String {
        "CREATE TRIGGER \(name) AFTER \(event) BEGIN\n\(body)\nEND"
    }

    private static let searchV1: [String] = [
        "CREATE TABLE search_docs (doc INTEGER PRIMARY KEY, item_id TEXT NOT NULL UNIQUE) STRICT",
        """
        CREATE VIRTUAL TABLE item_search USING fts5(
            title, notes, source, tags, article, transcript,
            tokenize = '\(tokenizer)'
        )
        """,
        trigger("items_search_insert", "INSERT ON items", reindex("NEW.id")),
        trigger(
            "items_search_update", "UPDATE OF title, body_md, source_title, source_domain, source_url ON items",
            reindex("NEW.id")),
        trigger("items_search_delete", "DELETE ON items", """
            DELETE FROM item_search WHERE rowid = (SELECT doc FROM search_docs WHERE item_id = OLD.id);
            DELETE FROM search_docs WHERE item_id = OLD.id;
            """),
        trigger("item_tags_search_insert", "INSERT ON item_tags", reindex("NEW.item_id")),
        trigger("item_tags_search_update", "UPDATE OF tag, deleted_at, item_id ON item_tags", reindex("NEW.item_id")),
        trigger("item_tags_search_delete", "DELETE ON item_tags", reindex("OLD.item_id")),
        trigger("search_text_search_insert", "INSERT ON search_text", reindex("NEW.item_id")),
        trigger("search_text_search_update", "UPDATE ON search_text", reindex("NEW.item_id")),
        trigger("search_text_search_delete", "DELETE ON search_text", reindex("OLD.item_id")),
    ]
}
