package com.novascan.app.data.local

import androidx.room.Dao
import androidx.room.Database
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.RoomDatabase
import androidx.room.Transaction
import androidx.room.Update
import kotlinx.coroutines.flow.Flow

@Dao
interface DocumentDao {
    @Transaction
    @Query("SELECT * FROM documents ORDER BY updatedAt DESC")
    fun observeAllDocuments(): Flow<List<DocumentWithPages>>

    @Transaction
    @Query("SELECT * FROM documents WHERE id = :id")
    fun observeDocumentById(id: String): Flow<DocumentWithPages?>

    @Transaction
    @Query("SELECT * FROM documents WHERE id = :id")
    suspend fun getDocumentById(id: String): DocumentWithPages?

    @Transaction
    @Query(
        """
        SELECT DISTINCT d.* FROM documents d
        LEFT JOIN pages p ON p.documentId = d.id
        LEFT JOIN pages_fts fts ON fts.rowid = p.rowid
        WHERE d.trashed = 0 AND (
            fts.ocrText MATCH :ftsQuery
            OR d.title LIKE '%' || :rawQuery || '%'
            OR d.folder LIKE '%' || :rawQuery || '%'
            OR d.tagsCsv LIKE '%' || :rawQuery || '%'
        )
        ORDER BY d.updatedAt DESC
        """
    )
    fun searchDocumentsFts(ftsQuery: String, rawQuery: String): Flow<List<DocumentWithPages>>

    @Transaction
    @Query(
        """
        SELECT DISTINCT d.* FROM documents d
        LEFT JOIN pages p ON p.documentId = d.id
        WHERE d.trashed = 0 AND (
            d.title LIKE '%' || :query || '%'
            OR d.folder LIKE '%' || :query || '%'
            OR d.tagsCsv LIKE '%' || :query || '%'
            OR p.ocrText LIKE '%' || :query || '%'
        )
        ORDER BY d.updatedAt DESC
        """
    )
    fun searchDocuments(query: String): Flow<List<DocumentWithPages>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertDocument(document: DocumentEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertPages(pages: List<PageEntity>)

    @Update
    suspend fun updatePage(page: PageEntity)

    @Query("DELETE FROM pages WHERE id = :pageId")
    suspend fun deletePageById(pageId: String)

    @Query("DELETE FROM documents WHERE id = :documentId")
    suspend fun deleteDocumentPermanently(documentId: String)
}

@Dao
interface VaultDao {
    @Query("SELECT * FROM secure_vault ORDER BY createdAt DESC")
    fun observeVaultEntries(): Flow<List<VaultEntity>>

    @Query("SELECT * FROM secure_vault")
    suspend fun getAllVaultEntries(): List<VaultEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertVaultEntry(entry: VaultEntity)

    @Query("DELETE FROM secure_vault WHERE id = :id")
    suspend fun deleteVaultEntry(id: String)
}

@Database(
    entities = [
        DocumentEntity::class,
        PageEntity::class,
        PageFtsEntity::class,
        VaultEntity::class
    ],
    version = 2,
    exportSchema = false
)
abstract class NovaScanDatabase : RoomDatabase() {
    abstract fun documentDao(): DocumentDao
    abstract fun vaultDao(): VaultDao
}
