package com.jet.asternotes

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.util.Base64
import android.webkit.MimeTypeMap
import androidx.activity.result.ActivityResult
import androidx.documentfile.provider.DocumentFile
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONObject

@InvokeArg
class ScanVaultArgs {
    lateinit var rootPath: String
}

@InvokeArg
class FilePathArgs {
    lateinit var filePath: String
}

@InvokeArg
class WriteVaultFileArgs {
    lateinit var filePath: String
    lateinit var bytesBase64: String
}

@InvokeArg
class CreateNoteArgs {
    lateinit var parentDir: String
    lateinit var baseStem: String
    lateinit var ext: String
    lateinit var bytesBase64: String
}

@InvokeArg
class CreateFolderArgs {
    lateinit var parentDir: String
    lateinit var baseName: String
}

@InvokeArg
class RenameItemArgs {
    lateinit var oldPath: String
    lateinit var newName: String
}

@InvokeArg
class DeleteItemArgs {
    lateinit var targetPath: String
}

@InvokeArg
class MoveItemArgs {
    lateinit var sourcePath: String
    var sourceParent: String? = null
    lateinit var targetDir: String
}

@InvokeArg
class TrashItemArgs {
    lateinit var rootPath: String
    lateinit var targetPath: String
    var sourceParent: String? = null
    var originalRelDir: String? = null
}

@InvokeArg
class TrashTargetArgs {
    lateinit var rootPath: String
    lateinit var trashPath: String
}

@InvokeArg
class ReadAssetArgs {
    lateinit var rootPath: String
    lateinit var docPath: String
    var docParent: String? = null
    lateinit var sourceRef: String
}

@InvokeArg
class SaveAttachmentArgs {
    lateinit var rootPath: String
    lateinit var docPath: String
    var docParent: String? = null
    lateinit var fileName: String
    lateinit var bytesBase64: String
}

@TauriPlugin
class VaultSafPlugin(private val activity: Activity) : Plugin(activity) {

    companion object {
        private const val TRASH_DIR_NAME = ".trash"
        private const val TRASH_META_FILE = ".trash-meta.json"
        private const val ATTACHMENTS_DIR_NAME = "附件"
        // Android SAF 中只有 application/octet-stream 不会触发系统擅自追加 .zip/.txt 后缀
        private const val RAW_MIME = "application/octet-stream"
    }

    // 1. 调起 Android 系统文件夹授权选择器，并持久化读写权限
    @Command
    fun pickVaultTree(invoke: Invoke) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
            )
        }
        startActivityForResult(invoke, intent, "onPickVaultResult")
    }

    @ActivityCallback
    fun onPickVaultResult(invoke: Invoke, result: ActivityResult) {
        val treeUri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || treeUri == null) {
            invoke.reject("已取消选择仓库目录")
            return
        }

        try {
            val takeFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION or
                Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            activity.contentResolver.takePersistableUriPermission(treeUri, takeFlags)

            val rootDoc = DocumentFile.fromTreeUri(activity, treeUri)
            val ret = JSObject().apply {
                put("uri", treeUri.toString())
                put("name", rootDoc?.name ?: "本地仓库")
            }
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject("授权目录失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    // 2. 递归扫描 SAF 目录树
    @Command
    fun scanVaultTree(invoke: Invoke) {
        val args = invoke.parseArgs(ScanVaultArgs::class.java)
        try {
            val treeUri = Uri.parse(args.rootPath)
            val rootDoc = DocumentFile.fromTreeUri(activity, treeUri)
            if (rootDoc == null || !rootDoc.exists() || !rootDoc.isDirectory) {
                invoke.reject("仓库目录不存在或权限已失效，请重新选择目录")
                return
            }

            val rootObj = JSObject().apply {
                put("name", rootDoc.name ?: "本地仓库")
                put("path", rootDoc.uri.toString())
                put("parentPath", "")
                put("isDir", true)
                put("ext", "")
                put("modifiedAt", rootDoc.lastModified().coerceAtLeast(0L))
                put("size", 0L)
                put("children", scanChildrenRecursive(rootDoc, rootDoc.uri.toString(), 0))
            }
            invoke.resolve(rootObj)
        } catch (e: Exception) {
            invoke.reject("扫描仓库失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    private fun scanChildrenRecursive(dirDoc: DocumentFile, parentUriStr: String, depth: Int): JSArray {
        val result = JSArray()
        if (depth > 10) return result

        val children = dirDoc.listFiles()
        val dirs = mutableListOf<DocumentFile>()
        val files = mutableListOf<DocumentFile>()

        for (child in children) {
            val name = child.name ?: continue
            if (name.startsWith(".")) continue
            if (child.isDirectory) {
                dirs.add(child)
            } else {
                val lower = name.lowercase()
                if (lower.endsWith(".textpack") || lower.endsWith(".md") || lower.endsWith(".markdown")) {
                    files.add(child)
                }
            }
        }

        dirs.sortBy { it.name?.lowercase() ?: "" }
        files.sortBy { it.name?.lowercase() ?: "" }

        for (d in dirs) {
            val uriStr = d.uri.toString()
            val node = JSObject().apply {
                put("name", d.name ?: "未命名文件夹")
                put("path", uriStr)
                put("parentPath", parentUriStr)
                put("isDir", true)
                put("ext", "")
                put("modifiedAt", d.lastModified().coerceAtLeast(0L))
                put("size", 0L)
                put("children", scanChildrenRecursive(d, uriStr, depth + 1))
            }
            result.put(node)
        }

        for (f in files) {
            val fname = f.name ?: continue
            val ext = fname.substringAfterLast('.', "").lowercase()
            val node = JSObject().apply {
                put("name", fname)
                put("path", f.uri.toString())
                put("parentPath", parentUriStr)
                put("isDir", false)
                put("ext", ext)
                put("modifiedAt", f.lastModified().coerceAtLeast(0L))
                put("size", f.length().coerceAtLeast(0L))
                put("children", JSArray())
            }
            result.put(node)
        }

        return result
    }

    // 3. 读取文件字节
    @Command
    fun readVaultFile(invoke: Invoke) {
        val args = invoke.parseArgs(FilePathArgs::class.java)
        try {
            val uri = Uri.parse(args.filePath)
            val bytes = activity.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                ?: throw IllegalStateException("无法打开文件流")
            val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
            invoke.resolve(JSObject().apply { put("bytesBase64", b64) })
        } catch (e: Exception) {
            invoke.reject("读取文件失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    // 4. 原位覆盖写入
    @Command
    fun writeVaultFile(invoke: Invoke) {
        val args = invoke.parseArgs(WriteVaultFileArgs::class.java)
        try {
            val uri = Uri.parse(args.filePath)
            val bytes = Base64.decode(args.bytesBase64, Base64.DEFAULT)
            val out = activity.contentResolver.openOutputStream(uri, "wt")
                ?: activity.contentResolver.openOutputStream(uri, "w")
                ?: throw IllegalStateException("无法写入目标文件")
            out.use { it.write(bytes) }
            invoke.resolve(JSObject().apply { put("path", args.filePath) })
        } catch (e: Exception) {
            invoke.reject("保存文件失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    // 5. 新建不重名笔记（修复 Android SAF 自动追加 .zip 后缀问题）
    @Command
    fun createVaultNote(invoke: Invoke) {
        val args = invoke.parseArgs(CreateNoteArgs::class.java)
        try {
            val parentDoc = resolveDirDoc(args.parentDir)
                ?: throw IllegalStateException("目标文件夹不存在")
            val existingNames = parentDoc.listFiles().mapNotNull { it.name?.lowercase() }.toSet()

            val base = args.baseStem.ifBlank { "未命名" }
            var stem = base
            var idx = 1
            while (existingNames.contains("${stem}.${args.ext}".lowercase())) {
                stem = "$base $idx"
                idx += 1
            }

            val finalName = "${stem}.${args.ext}"
            val createdUri = createExactFile(parentDoc, finalName)

            val bytes = Base64.decode(args.bytesBase64, Base64.DEFAULT)
            val out = activity.contentResolver.openOutputStream(createdUri, "wt")
                ?: activity.contentResolver.openOutputStream(createdUri, "w")
                ?: throw IllegalStateException("无法写入新建文件")
            out.use { it.write(bytes) }

            invoke.resolve(JSObject().apply { put("path", createdUri.toString()) })
        } catch (e: Exception) {
            invoke.reject("新建笔记失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    // 6. 新建不重名文件夹
    @Command
    fun createUniqueVaultFolder(invoke: Invoke) {
        val args = invoke.parseArgs(CreateFolderArgs::class.java)
        try {
            val parentDoc = resolveDirDoc(args.parentDir)
                ?: throw IllegalStateException("父目录不存在")
            val existingNames = parentDoc.listFiles().mapNotNull { it.name?.lowercase() }.toSet()

            val base = args.baseName.ifBlank { "未命名文件夹" }
            var candidate = base
            var idx = 1
            while (existingNames.contains(candidate.lowercase())) {
                candidate = "$base $idx"
                idx += 1
            }

            val created = parentDoc.createDirectory(candidate)
                ?: throw IllegalStateException("系统拒绝创建文件夹")
            invoke.resolve(JSObject().apply { put("path", created.uri.toString()) })
        } catch (e: Exception) {
            invoke.reject("新建文件夹失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    // 7. 重命名（使用 DocumentsContract.renameDocument，修复 SingleDocumentFile.renameTo 抛出 null 异常）
    @Command
    fun renameVaultItem(invoke: Invoke) {
        val args = invoke.parseArgs(RenameItemArgs::class.java)
        try {
            val uri = Uri.parse(args.oldPath)
            val (oldName, isDir) = queryDisplayNameAndIsDir(uri)

            val trimmed = args.newName.trim()
            if (trimmed.isEmpty() || trimmed.any { it in "/\\:*?\"<>|" }) {
                throw IllegalStateException("名称包含非法字符或为空")
            }

            val finalName = if (!isDir && oldName.contains('.')) {
                val ext = oldName.substringAfterLast('.')
                if (!trimmed.lowercase().endsWith(".${ext.lowercase()}")) "$trimmed.$ext" else trimmed
            } else {
                trimmed
            }

            if (finalName == oldName) {
                invoke.resolve(JSObject().apply { put("path", args.oldPath) })
                return
            }

            val renamedUri = DocumentsContract.renameDocument(activity.contentResolver, uri, finalName)
                ?: throw IllegalStateException("重命名被拒绝或已存在同名项目")

            invoke.resolve(JSObject().apply { put("path", renamedUri.toString()) })
        } catch (e: Exception) {
            invoke.reject("重命名失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    // 8. 物理删除
    @Command
    fun deleteVaultItem(invoke: Invoke) {
        val args = invoke.parseArgs(DeleteItemArgs::class.java)
        try {
            val uri = Uri.parse(args.targetPath)
            val deleted = try {
                DocumentsContract.deleteDocument(activity.contentResolver, uri)
            } catch (_: Exception) {
                val doc = DocumentFile.fromTreeUri(activity, uri)
                    ?: DocumentFile.fromSingleUri(activity, uri)
                doc == null || !doc.exists() || doc.delete()
            }
            if (!deleted) {
                throw IllegalStateException("删除操作未成功")
            }
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("删除失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    // 9. 创建副本
    @Command
    fun duplicateVaultFile(invoke: Invoke) {
        val args = invoke.parseArgs(FilePathArgs::class.java)
        try {
            val srcUri = Uri.parse(args.filePath)
            val srcDoc = DocumentFile.fromSingleUri(activity, srcUri)
                ?: throw IllegalStateException("源文件不存在")
            val parentDoc = srcDoc.parentFile
                ?: throw IllegalStateException("无法获取父目录")

            val origName = srcDoc.name ?: "笔记.textpack"
            val stem = origName.substringBeforeLast('.', origName)
            val ext = origName.substringAfterLast('.', "textpack")
            val existingNames = parentDoc.listFiles().mapNotNull { it.name?.lowercase() }.toSet()

            var idx = 1
            var copyName = "$stem 副本.$ext"
            while (existingNames.contains(copyName.lowercase())) {
                idx += 1
                copyName = "$stem 副本 $idx.$ext"
            }

            val dstUri = createExactFile(parentDoc, copyName)
            val bytes = activity.contentResolver.openInputStream(srcUri)?.use { it.readBytes() }
                ?: throw IllegalStateException("读取源文件失败")
            val out = activity.contentResolver.openOutputStream(dstUri, "wt")
                ?: activity.contentResolver.openOutputStream(dstUri, "w")
                ?: throw IllegalStateException("写入副本失败")
            out.use { it.write(bytes) }

            invoke.resolve(JSObject().apply { put("path", dstUri.toString()) })
        } catch (e: Exception) {
            invoke.reject("创建副本失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    // 10. 移动文件或文件夹
    @Command
    fun moveVaultItem(invoke: Invoke) {
        val args = invoke.parseArgs(MoveItemArgs::class.java)
        try {
            val srcUri = Uri.parse(args.sourcePath)
            val dstDirUri = Uri.parse(args.targetDir)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && !args.sourceParent.isNullOrBlank()) {
                val movedUri = DocumentsContract.moveDocument(
                    activity.contentResolver,
                    srcUri,
                    Uri.parse(args.sourceParent),
                    dstDirUri
                )
                if (movedUri != null) {
                    invoke.resolve(JSObject().apply { put("path", movedUri.toString()) })
                    return
                }
            }
            invoke.reject("当前存储提供器不支持直接移动此项目")
        } catch (e: Exception) {
            invoke.reject("移动失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    // ==================== 11～15. 仓库内 .trash 回收站 ====================

    @Command
    fun trashVaultItem(invoke: Invoke) {
        val args = invoke.parseArgs(TrashItemArgs::class.java)
        try {
            val rootDoc = resolveDirDoc(args.rootPath)
                ?: throw IllegalStateException("仓库目录不存在或权限已失效")
            val trashDir = getOrCreateTrashDir(rootDoc)
                ?: throw IllegalStateException("无法创建 .trash 目录")

            val parentDoc = if (!args.sourceParent.isNullOrBlank()) {
                resolveDirDoc(args.sourceParent!!)
            } else {
                rootDoc
            }
            val srcDoc = parentDoc?.listFiles()?.firstOrNull { it.uri.toString() == args.targetPath }
                ?: DocumentFile.fromTreeUri(activity, Uri.parse(args.targetPath))
                ?: DocumentFile.fromSingleUri(activity, Uri.parse(args.targetPath))
                ?: throw IllegalStateException("找不到要删除的项目")

            val origName = srcDoc.name ?: "未命名"
            val isDir = srcDoc.isDirectory
            val existingNames = trashDir.listFiles().mapNotNull { it.name?.lowercase() }.toSet()
            val desiredName = pickUniqueName(origName, isDir, existingNames, null)

            val movedDoc = moveOrCopyToDir(
                srcDoc = srcDoc,
                srcParentUri = parentDoc?.uri,
                dstDir = trashDir,
                targetName = desiredName,
                allowDirectMove = (desiredName == origName)
            )
            val storedName = movedDoc.name ?: desiredName
            val deletedAt = System.currentTimeMillis()
            val relDir = normalizeRelDir(args.originalRelDir ?: "")

            val metaRoot = readTrashMeta(trashDir)
            val itemsObj = metaRoot.optJSONObject("items") ?: JSONObject().also { metaRoot.put("items", it) }
            itemsObj.put(
                storedName,
                JSONObject().apply {
                    put("originalName", origName)
                    put("originalRelDir", relDir)
                    put("deletedAt", deletedAt)
                    put("isDir", isDir)
                }
            )
            writeTrashMeta(trashDir, metaRoot)

            val ext = if (isDir) "" else origName.substringAfterLast('.', "").lowercase()
            invoke.resolve(
                JSObject().apply {
                    put("id", storedName)
                    put("name", origName)
                    put("path", movedDoc.uri.toString())
                    put("isDir", isDir)
                    put("ext", ext)
                    put("originalRelDir", relDir)
                    put("deletedAt", deletedAt)
                }
            )
        } catch (e: Exception) {
            invoke.reject("移入回收站失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    @Command
    fun listVaultTrash(invoke: Invoke) {
        val args = invoke.parseArgs(ScanVaultArgs::class.java)
        try {
            val rootDoc = resolveDirDoc(args.rootPath)
                ?: throw IllegalStateException("仓库目录不存在或权限已失效")
            val trashDir = findChildDir(rootDoc, TRASH_DIR_NAME)
            val arr = JSArray()
            if (trashDir == null || !trashDir.exists()) {
                invoke.resolve(JSObject().apply { put("items", arr) })
                return
            }

            val metaItems = readTrashMeta(trashDir).optJSONObject("items")
            val list = mutableListOf<Pair<Long, JSObject>>()

            for (child in trashDir.listFiles()) {
                val storedName = child.name ?: continue
                if (storedName.startsWith(".")) continue
                val isDir = child.isDirectory
                val entryMeta = metaItems?.optJSONObject(storedName)
                val origName = entryMeta?.optString("originalName", "").takeUnless { it.isNullOrBlank() }
                    ?: storedName
                val relDir = entryMeta?.optString("originalRelDir", "") ?: ""
                val deletedAt = entryMeta?.optLong("deletedAt", 0L)?.takeIf { it > 0L }
                    ?: child.lastModified()
                val ext = if (isDir) "" else origName.substringAfterLast('.', "").lowercase()

                val obj = JSObject().apply {
                    put("id", storedName)
                    put("name", origName)
                    put("path", child.uri.toString())
                    put("isDir", isDir)
                    put("ext", ext)
                    put("originalRelDir", relDir)
                    put("deletedAt", deletedAt)
                }
                list.add(deletedAt to obj)
            }

            list.sortByDescending { it.first }
            for ((_, obj) in list) {
                arr.put(obj)
            }
            invoke.resolve(JSObject().apply { put("items", arr) })
        } catch (e: Exception) {
            invoke.reject("读取回收站失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    @Command
    fun restoreVaultTrashItem(invoke: Invoke) {
        val args = invoke.parseArgs(TrashTargetArgs::class.java)
        try {
            val rootDoc = resolveDirDoc(args.rootPath)
                ?: throw IllegalStateException("仓库目录不存在或权限已失效")
            val trashDir = findChildDir(rootDoc, TRASH_DIR_NAME)
                ?: throw IllegalStateException("回收站目录不存在")
            val srcDoc = trashDir.listFiles().firstOrNull { it.uri.toString() == args.trashPath }
                ?: throw IllegalStateException("回收站中找不到该项目")

            val storedName = srcDoc.name ?: throw IllegalStateException("无效的项目名称")
            val isDir = srcDoc.isDirectory
            val metaRoot = readTrashMeta(trashDir)
            val itemsObj = metaRoot.optJSONObject("items")
            val entryMeta = itemsObj?.optJSONObject(storedName)

            val origName = entryMeta?.optString("originalName", "").takeUnless { it.isNullOrBlank() }
                ?: storedName
            val relDir = normalizeRelDir(entryMeta?.optString("originalRelDir", "") ?: "")

            var destDir = rootDoc
            if (relDir.isNotEmpty()) {
                for (seg in relDir.split('/')) {
                    destDir = findChildDir(destDir, seg)
                        ?: destDir.createDirectory(seg)
                        ?: throw IllegalStateException("无法重建目录: $seg")
                }
            }

            val destExisting = destDir.listFiles().mapNotNull { it.name?.lowercase() }.toSet()
            val destName = pickUniqueName(origName, isDir, destExisting, "恢复")
            val allowDirectMove = !destExisting.contains(storedName.lowercase())

            val restoredDoc = moveOrCopyToDir(
                srcDoc = srcDoc,
                srcParentUri = trashDir.uri,
                dstDir = destDir,
                targetName = destName,
                allowDirectMove = allowDirectMove
            )

            itemsObj?.remove(storedName)
            writeTrashMeta(trashDir, metaRoot)

            invoke.resolve(JSObject().apply { put("path", restoredDoc.uri.toString()) })
        } catch (e: Exception) {
            invoke.reject("恢复失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    @Command
    fun deleteVaultTrashItem(invoke: Invoke) {
        val args = invoke.parseArgs(TrashTargetArgs::class.java)
        try {
            val rootDoc = resolveDirDoc(args.rootPath)
                ?: throw IllegalStateException("仓库目录不存在或权限已失效")
            val trashDir = findChildDir(rootDoc, TRASH_DIR_NAME)
                ?: throw IllegalStateException("回收站目录不存在")
            val targetDoc = trashDir.listFiles().firstOrNull { it.uri.toString() == args.trashPath }
            if (targetDoc != null) {
                val storedName = targetDoc.name
                if (!targetDoc.delete()) {
                    throw IllegalStateException("彻底删除未成功")
                }
                if (storedName != null) {
                    val metaRoot = readTrashMeta(trashDir)
                    metaRoot.optJSONObject("items")?.remove(storedName)
                    writeTrashMeta(trashDir, metaRoot)
                }
            }
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("彻底删除失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    @Command
    fun emptyVaultTrash(invoke: Invoke) {
        val args = invoke.parseArgs(ScanVaultArgs::class.java)
        try {
            val rootDoc = resolveDirDoc(args.rootPath)
                ?: throw IllegalStateException("仓库目录不存在或权限已失效")
            val trashDir = findChildDir(rootDoc, TRASH_DIR_NAME)
            if (trashDir != null && trashDir.exists()) {
                for (child in trashDir.listFiles()) {
                    child.delete()
                }
            }
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("清空回收站失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    // ==================== 16～18. 附件读取、打开与上传保存 ====================

    @Command
    fun readVaultAsset(invoke: Invoke) {
        val args = invoke.parseArgs(ReadAssetArgs::class.java)
        try {
            val targetDoc = resolveAssetDoc(args)
            val bytes = activity.contentResolver.openInputStream(targetDoc.uri)?.use { it.readBytes() }
                ?: throw IllegalStateException("无法读取附件流")
            val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
            invoke.resolve(JSObject().apply { put("bytesBase64", b64) })
        } catch (e: Exception) {
            invoke.reject("读取附件失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    @Command
    fun openVaultAsset(invoke: Invoke) {
        val args = invoke.parseArgs(ReadAssetArgs::class.java)
        try {
            val targetDoc = resolveAssetDoc(args)
            val fileName = targetDoc.name ?: "附件"
            val ext = fileName.substringAfterLast('.', "").lowercase()
            val mime = targetDoc.type?.takeIf { it.isNotBlank() && it != RAW_MIME }
                ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
                ?: "*/*"

            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(targetDoc.uri, mime)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            try {
                activity.startActivity(intent)
            } catch (_: ActivityNotFoundException) {
                val chooser = Intent.createChooser(intent, "选择打开方式").apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                activity.startActivity(chooser)
            }
            invoke.resolve(JSObject().apply { put("name", fileName) })
        } catch (e: Exception) {
            invoke.reject("打开附件失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    @Command
    fun saveVaultAttachment(invoke: Invoke) {
        val args = invoke.parseArgs(SaveAttachmentArgs::class.java)
        try {
            val rootDoc = resolveDirDoc(args.rootPath)
                ?: throw IllegalStateException("仓库目录不存在或权限已失效")
            val baseDir = args.docParent?.takeIf { it.isNotBlank() }?.let { resolveDirDoc(it) } ?: rootDoc
            val attachDir = findChildDir(baseDir, ATTACHMENTS_DIR_NAME)
                ?: baseDir.createDirectory(ATTACHMENTS_DIR_NAME)
                ?: throw IllegalStateException("无法创建附件目录")

            val safeName = args.fileName
                .trim()
                .replace(Regex("[/\\\\:*?\"<>|]"), "_")
                .takeUnless { it.isBlank() || it == "." || it == ".." }
                ?: "附件"

            val existingLower = attachDir.listFiles().mapNotNull { it.name?.lowercase() }.toSet()
            val finalName = pickUniqueName(safeName, false, existingLower, null)
            val createdUri = createExactFile(attachDir, finalName)

            val bytes = Base64.decode(args.bytesBase64, Base64.DEFAULT)
            val out = activity.contentResolver.openOutputStream(createdUri, "wt")
                ?: activity.contentResolver.openOutputStream(createdUri, "w")
                ?: throw IllegalStateException("无法写入附件文件")
            out.use { it.write(bytes) }

            val actualName = queryDisplayNameAndIsDir(createdUri).first.ifBlank { finalName }
            invoke.resolve(
                JSObject().apply {
                    put("fileName", actualName)
                    put("relPath", "$ATTACHMENTS_DIR_NAME/$actualName")
                    put("fullPath", createdUri.toString())
                }
            )
        } catch (e: Exception) {
            invoke.reject("保存附件失败: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    // ==================== 内部辅助方法 ====================

    private fun resolveDirDoc(uriStr: String): DocumentFile? {
        val uri = Uri.parse(uriStr)
        return DocumentFile.fromTreeUri(activity, uri)
    }

    private fun queryDisplayNameAndIsDir(uri: Uri): Pair<String, Boolean> {
        var name = ""
        var isDir = false
        try {
            activity.contentResolver.query(
                uri,
                arrayOf(
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_MIME_TYPE
                ),
                null,
                null,
                null
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                    val mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                    if (nameIdx >= 0) name = cursor.getString(nameIdx) ?: ""
                    if (mimeIdx >= 0) isDir = cursor.getString(mimeIdx) == DocumentsContract.Document.MIME_TYPE_DIR
                }
            }
        } catch (_: Exception) {
        }
        if (name.isBlank()) {
            val fallback = DocumentFile.fromSingleUri(activity, uri)
                ?: DocumentFile.fromTreeUri(activity, uri)
            name = fallback?.name ?: ""
            isDir = fallback?.isDirectory ?: false
        }
        return name to isDir
    }

    // 用 RAW_MIME 创建文件，并在定制 ROM 擅自附加后缀时自动校正回原始文件名
    private fun createExactFile(parentDoc: DocumentFile, finalName: String): Uri {
        val created = parentDoc.createFile(RAW_MIME, finalName)
            ?: throw IllegalStateException("系统拒绝创建文件: $finalName")
        var createdUri = created.uri
        val createdName = created.name ?: queryDisplayNameAndIsDir(createdUri).first
        if (createdName.isNotBlank() && !createdName.equals(finalName, ignoreCase = true)) {
            try {
                val fixed = DocumentsContract.renameDocument(activity.contentResolver, createdUri, finalName)
                if (fixed != null) createdUri = fixed
            } catch (_: Exception) {
            }
        }
        return createdUri
    }

    private fun findChildDir(parent: DocumentFile, name: String): DocumentFile? {
        return parent.listFiles().firstOrNull { it.isDirectory && it.name == name }
    }

    private fun getOrCreateTrashDir(rootDoc: DocumentFile): DocumentFile? {
        return findChildDir(rootDoc, TRASH_DIR_NAME) ?: rootDoc.createDirectory(TRASH_DIR_NAME)
    }

    private fun normalizeRelDir(raw: String): String {
        return raw.replace('\\', '/')
            .split('/')
            .filter { it.isNotBlank() && it != "." && it != ".." }
            .joinToString("/")
    }

    private fun pickUniqueName(
        desired: String,
        isDir: Boolean,
        existingLower: Set<String>,
        restoreTag: String?
    ): String {
        if (!existingLower.contains(desired.lowercase())) return desired
        val dot = if (isDir) -1 else desired.lastIndexOf('.')
        val stem = if (dot > 0) desired.substring(0, dot) else desired
        val ext = if (dot > 0) desired.substring(dot) else ""
        var idx = 1
        while (true) {
            val candidate = when {
                restoreTag != null && idx == 1 -> "$stem ($restoreTag)$ext"
                restoreTag != null -> "$stem ($restoreTag $idx)$ext"
                else -> "$stem (${idx + 1})$ext"
            }
            if (!existingLower.contains(candidate.lowercase())) return candidate
            idx += 1
        }
    }

    private fun moveOrCopyToDir(
        srcDoc: DocumentFile,
        srcParentUri: Uri?,
        dstDir: DocumentFile,
        targetName: String,
        allowDirectMove: Boolean
    ): DocumentFile {
        if (allowDirectMove && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && srcParentUri != null) {
            try {
                val movedUri = DocumentsContract.moveDocument(
                    activity.contentResolver,
                    srcDoc.uri,
                    srcParentUri,
                    dstDir.uri
                )
                if (movedUri != null) {
                    var finalUri: Uri = movedUri
                    val currentName = queryDisplayNameAndIsDir(finalUri).first
                    if (currentName.isNotBlank() && currentName != targetName) {
                        try {
                            val renamed = DocumentsContract.renameDocument(activity.contentResolver, finalUri, targetName)
                            if (renamed != null) finalUri = renamed
                        } catch (_: Exception) {
                        }
                    }
                    val targetUri: Uri = finalUri
                    val movedDoc = dstDir.listFiles().firstOrNull { it.uri == targetUri }
                        ?: DocumentFile.fromSingleUri(activity, targetUri)
                    if (movedDoc != null) return movedDoc
                }
            } catch (_: Exception) {
            }
        }
        val copied = copyDocumentRecursive(srcDoc, dstDir, targetName)
        srcDoc.delete()
        return copied
    }

    private fun copyDocumentRecursive(
        srcDoc: DocumentFile,
        dstParent: DocumentFile,
        targetName: String
    ): DocumentFile {
        if (srcDoc.isDirectory) {
            val newDir = dstParent.createDirectory(targetName)
                ?: throw IllegalStateException("无法创建目标文件夹: $targetName")
            for (child in srcDoc.listFiles()) {
                val childName = child.name ?: continue
                copyDocumentRecursive(child, newDir, childName)
            }
            return newDir
        } else {
            val newUri = createExactFile(dstParent, targetName)
            activity.contentResolver.openInputStream(srcDoc.uri)?.use { input ->
                val out = activity.contentResolver.openOutputStream(newUri, "wt")
                    ?: activity.contentResolver.openOutputStream(newUri, "w")
                    ?: throw IllegalStateException("无法写入目标文件")
                out.use { output -> input.copyTo(output) }
            } ?: throw IllegalStateException("读取源文件失败")
            return dstParent.listFiles().firstOrNull { it.uri == newUri }
                ?: DocumentFile.fromSingleUri(activity, newUri)
                ?: throw IllegalStateException("无法定位已复制文件")
        }
    }

    private fun readTrashMeta(trashDir: DocumentFile): JSONObject {
        val metaDoc = trashDir.listFiles().firstOrNull { !it.isDirectory && it.name == TRASH_META_FILE }
            ?: return JSONObject().apply { put("items", JSONObject()) }
        return try {
            val text = activity.contentResolver.openInputStream(metaDoc.uri)?.use {
                it.readBytes().toString(Charsets.UTF_8)
            } ?: ""
            if (text.isBlank()) JSONObject().apply { put("items", JSONObject()) } else JSONObject(text)
        } catch (_: Exception) {
            JSONObject().apply { put("items", JSONObject()) }
        }
    }

    private fun writeTrashMeta(trashDir: DocumentFile, meta: JSONObject) {
        try {
            val metaUri = trashDir.listFiles()
                .firstOrNull { !it.isDirectory && it.name == TRASH_META_FILE }
                ?.uri
                ?: createExactFile(trashDir, TRASH_META_FILE)
            val bytes = meta.toString(2).toByteArray(Charsets.UTF_8)
            val out = activity.contentResolver.openOutputStream(metaUri, "wt")
                ?: activity.contentResolver.openOutputStream(metaUri, "w")
                ?: return
            out.use { it.write(bytes) }
        } catch (_: Exception) {
        }
    }

    private fun resolveAssetDoc(args: ReadAssetArgs): DocumentFile {
        val rootDoc = resolveDirDoc(args.rootPath)
            ?: throw IllegalStateException("仓库目录不存在或权限已失效")
        val docParentDoc = args.docParent?.takeIf { it.isNotBlank() }?.let { resolveDirDoc(it) } ?: rootDoc

        val rawClean = args.sourceRef
            .trim()
            .removePrefix("<")
            .removeSuffix(">")
            .substringBefore('?')
            .substringBefore('#')
            .trim()
            .replace('\\', '/')
        val decoded = Uri.decode(rawClean) ?: rawClean
        val rel = decoded.removePrefix("./").removePrefix("/")
        val fileName = rel.substringAfterLast('/')

        return findByRelPath(docParentDoc, rel)
            ?: findByRelPath(rootDoc, rel)
            ?: findInCommonAttachmentDirs(docParentDoc, fileName)
            ?: findInCommonAttachmentDirs(rootDoc, fileName)
            ?: findFileByNameRecursive(docParentDoc, fileName.lowercase(), 0)
            ?: findFileByNameRecursive(rootDoc, fileName.lowercase(), 0)
            ?: throw IllegalStateException("找不到附件: $fileName")
    }

    private fun findByRelPath(baseDir: DocumentFile, relPath: String): DocumentFile? {
        val parts = relPath.split('/').filter { it.isNotBlank() && it != "." }
        if (parts.isEmpty() || parts.any { it == ".." }) return null
        var curr: DocumentFile = baseDir
        for (i in parts.indices) {
            val seg = parts[i]
            val next = curr.listFiles().firstOrNull { it.name.equals(seg, ignoreCase = true) } ?: return null
            if (i < parts.lastIndex) {
                if (!next.isDirectory) return null
                curr = next
            } else {
                return if (next.isFile) next else null
            }
        }
        return null
    }

    private fun findInCommonAttachmentDirs(baseDir: DocumentFile, fileName: String): DocumentFile? {
        if (fileName.isBlank()) return null
        val commonDirs = listOf("附件", "attachments", "Attachments", "assets", "Assets", "images", "img", "media")
        for (dirName in commonDirs) {
            val dir = baseDir.listFiles().firstOrNull { it.isDirectory && it.name.equals(dirName, ignoreCase = true) }
                ?: continue
            val hit = dir.listFiles().firstOrNull { it.isFile && it.name.equals(fileName, ignoreCase = true) }
            if (hit != null) return hit
        }
        return null
    }

    private fun findFileByNameRecursive(dir: DocumentFile, targetLower: String, depth: Int): DocumentFile? {
        if (depth > 6 || targetLower.isBlank()) return null
        val subdirs = mutableListOf<DocumentFile>()
        for (child in dir.listFiles()) {
            val name = child.name ?: continue
            if (name.startsWith(".")) continue
            if (child.isFile) {
                if (name.lowercase() == targetLower) return child
            } else if (child.isDirectory) {
                subdirs.add(child)
            }
        }
        for (sub in subdirs) {
            val hit = findFileByNameRecursive(sub, targetLower, depth + 1)
            if (hit != null) return hit
        }
        return null
    }
}